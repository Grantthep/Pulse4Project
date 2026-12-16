package main

import "testing"

func TestValidate(t *testing.T) {
	tok := "cpa_abcd1234_" + "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" // gitleaks:allow (test fixture)
	cases := []struct {
		cfg config
		ok  bool
	}{
		{config{URL: "https://api.example.com", Token: tok}, true},
		{config{URL: "http://api.example.com", Token: tok}, false},
		{config{URL: "http://localhost:8787", Token: tok, AllowHTTP: true}, true},
		{config{URL: "https://api.example.com", Token: "nope"}, false},
		{config{URL: "", Token: tok}, false},
	}
	for _, c := range cases {
		if err := validate(c.cfg); (err == nil) != c.ok {
			t.Errorf("%+v: err=%v", c.cfg, err)
		}
	}
}
