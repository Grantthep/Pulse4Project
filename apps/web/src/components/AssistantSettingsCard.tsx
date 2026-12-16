import { ollamaModelSchema, ollamaUrlSchema } from '@cloudpulse/shared';
import { useState } from 'react';
import { loadAssistant, saveAssistant } from '../lib/assistant';
import { Button } from './ui/button';
import { Card, CardHeader } from './ui/card';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { useToast } from './ui/toast';

export function AssistantSettingsCard() {
  const [initial] = useState(loadAssistant);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [url, setUrl] = useState(initial.url);
  const [model, setModel] = useState(initial.model);
  const toast = useToast();
  const urlCheck = ollamaUrlSchema.safeParse(url);
  const modelCheck = ollamaModelSchema.safeParse(model);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (enabled && (!urlCheck.success || !modelCheck.success)) return;
    saveAssistant({
      enabled,
      url: urlCheck.success ? urlCheck.data : initial.url,
      model: modelCheck.success ? modelCheck.data : initial.model,
    });
    toast.success(
      enabled ? 'Local assistant turned on for this browser.' : 'Local assistant is off.',
    );
  };

  return (
    <Card className="mt-6">
      <CardHeader
        title="Local AI assistant (optional)"
        description="Explains incidents with a model running on your own computer through Ollama. Off by default, saved only in this browser, and never sent to CloudPulse."
      />
      <form onSubmit={save} className="space-y-4 p-5" noValidate>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4"
          />
          Turn on the local assistant in this browser
        </label>
        {enabled && (
          <>
            <Field
              label="Ollama address"
              error={urlCheck.success ? undefined : urlCheck.error.issues[0]?.message}
              hint="Loopback only. Start Ollama with OLLAMA_ORIGINS set to this site's address."
            >
              <Input value={url} onChange={(e) => setUrl(e.target.value)} />
            </Field>
            <Field
              label="Model"
              error={modelCheck.success ? undefined : modelCheck.error.issues[0]?.message}
              hint="Any model you have pulled, for example llama3.2:3b."
            >
              <Input value={model} onChange={(e) => setModel(e.target.value)} />
            </Field>
          </>
        )}
        <Button type="submit">Save</Button>
      </form>
    </Card>
  );
}
