// Command cloudpulse-agent samples CPU, memory, disk and network once a minute and uploads
// batches to CloudPulse every five minutes, buffering up to 24 hours while offline.
//
//	cloudpulse-agent run  -url https://api.example.com -token-file /etc/cloudpulse/token
//	cloudpulse-agent once  (prints one sample as JSON and exits)
//	cloudpulse-agent version
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/Grantthep/Pulse4Project/services/agent/internal/agent"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/buffer"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/collect"
	"github.com/Grantthep/Pulse4Project/services/agent/internal/upload"
)

// version is set at build time: -ldflags "-X main.version=v0.4.0".
var version = "dev"

type config struct {
	URL       string
	Token     string
	DiskPath  string
	AllowHTTP bool
	Debug     bool
}

func main() {
	if isWindowsService() {
		runService()
		return
	}
	cmd := "run"
	args := os.Args[1:]
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	switch cmd {
	case "version":
		fmt.Println("cloudpulse-agent", version, runtime.GOOS+"/"+runtime.GOARCH)
	case "once":
		c := collect.New(diskFlag(args))
		_, _ = c.Collect(time.Now())
		time.Sleep(time.Second)
		s, err := c.Collect(time.Now())
		if err != nil {
			fmt.Fprintln(os.Stderr, "collect:", err)
			os.Exit(1)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(s)
	case "run":
		cfg, err := parse(args)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := run(ctx, cfg); err != nil {
			fmt.Fprintln(os.Stderr, err)
			// Exit 0 on a rejected token so systemd's Restart=on-failure does not loop forever.
			if errors.Is(err, upload.ErrStop) {
				os.Exit(0)
			}
			os.Exit(1)
		}
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q (use run, once or version)\n", cmd)
		os.Exit(2)
	}
}

func diskFlag(args []string) string {
	fs := flag.NewFlagSet("once", flag.ContinueOnError)
	d := fs.String("disk", "", "mount point or drive for disk usage")
	_ = fs.Parse(args)
	return *d
}

func parse(args []string) (config, error) {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	var cfg config
	var tokenFile string
	fs.StringVar(&cfg.URL, "url", os.Getenv("CLOUDPULSE_URL"), "API base URL (env CLOUDPULSE_URL)")
	fs.StringVar(&tokenFile, "token-file", os.Getenv("CLOUDPULSE_TOKEN_FILE"), "file holding the agent token (env CLOUDPULSE_TOKEN_FILE)")
	fs.StringVar(&cfg.DiskPath, "disk", os.Getenv("CLOUDPULSE_DISK"), "mount point or drive for disk usage (default / or C:\\)")
	fs.BoolVar(&cfg.AllowHTTP, "allow-http", false, "allow a plain http:// URL (local development only)")
	fs.BoolVar(&cfg.Debug, "debug", false, "log every upload")
	if err := fs.Parse(args); err != nil {
		return cfg, err
	}
	cfg.Token = strings.TrimSpace(os.Getenv("CLOUDPULSE_TOKEN"))
	if tokenFile != "" {
		b, err := os.ReadFile(tokenFile) //nolint:gosec // path is operator-supplied
		if err != nil {
			return cfg, fmt.Errorf("read token file: %w", err)
		}
		cfg.Token = strings.TrimSpace(string(b))
	}
	return cfg, validate(cfg)
}

func validate(cfg config) error {
	u, err := url.Parse(cfg.URL)
	if err != nil || u.Host == "" {
		return errors.New("set -url (or CLOUDPULSE_URL) to the CloudPulse API base URL")
	}
	if u.Scheme != "https" && !(cfg.AllowHTTP && u.Scheme == "http") {
		return errors.New("the API URL must use https:// (use -allow-http only for local development)")
	}
	if !strings.HasPrefix(cfg.Token, "cpa_") {
		return errors.New("set the agent token with -token-file or CLOUDPULSE_TOKEN (it starts with cpa_)")
	}
	return nil
}

func run(ctx context.Context, cfg config) error {
	level := slog.LevelInfo
	if cfg.Debug {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	host, _ := os.Hostname()
	a := &agent.Agent{
		Collector: collect.New(cfg.DiskPath),
		Sender: &upload.Client{
			BaseURL: strings.TrimRight(cfg.URL, "/"),
			Token:   cfg.Token,
			HTTP:    &http.Client{Timeout: 20 * time.Second},
			UA:      "cloudpulse-agent/" + version,
		},
		Buffer:      buffer.New(1440), // 24 hours of one-minute samples (~300 KB)
		Info:        upload.Info{Version: version, Hostname: host, OS: runtime.GOOS, Platform: platform(), Arch: runtime.GOARCH},
		Log:         log,
		SampleEvery: time.Minute,
		UploadEvery: 5 * time.Minute,
		Backlog:     time.Minute,
		Backoff:     upload.Backoff{Base: 30 * time.Second, Max: 30 * time.Minute},
	}
	log.Info("cloudpulse-agent started", "version", version, "api", a.Sender.(*upload.Client).BaseURL)
	err := a.Run(ctx)
	log.Info("cloudpulse-agent stopped")
	return err
}

func platform() string {
	if b, err := os.ReadFile("/etc/os-release"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if v, ok := strings.CutPrefix(line, "PRETTY_NAME="); ok {
				return strings.Trim(v, `"`)
			}
		}
	}
	return runtime.GOOS
}
