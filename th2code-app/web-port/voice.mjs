import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const local = (name) => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));

function splice(source, start, end, replacement = "") {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw Error("Voice source changed at " + start);
  return source.slice(0, from) + replacement + source.slice(to);
}

function session(source) {
  source = splice(
    source,
    "    const hasAudioConsent =",
    "      onLevel: (level: number) => {",
    "    const platform = localVoice(chooseRecordingMicrophone,\n",
  );
  source = splice(
    source,
    "      onError: (failure:",
    "    this.controller =",
    "      (failure) => { if (!this.disposed) void (failure ? this.controller.interruptRecording(failure) : this.stop()); }, () => this.cancel());\n",
  );
  source = splice(source, "      postProcess,", "      waitForDraft:");
  source = splice(
    source,
    "      canStart: () =>",
    "      getTranscriber:",
    "      canStart: () => Boolean(key.grantId),\n",
  );
  return (
    `import { localVoice } from ${local("./voice.tsx")};\n` +
    source
      .replace("      onLevel: (level: number) => {", "      (level: number) => {")
      .replace("retryFailedRecording: true", "retryFailedRecording: false")
      .replace(
        "const recordingStartedAt =",
        'if (state.phase === "idle") this.target = null;\n        const recordingStartedAt =',
      )
      .replace(
        "          recordingStartedAt,",
        "          target: this.target,\n          recordingStartedAt,",
      )
      .replace(
        "releaseRecording: async () => platform.cancelRecording()",
        "releaseRecording: async () => undefined",
      )
      .replace("const [rawAudio] = useRawAudioChoice();", "const rawAudio = false;")
  );
}

function input(source) {
  source = splice(source, "// Every mounted editor shares", "type DraftInput =");
  source = splice(
    source,
    "  const gt = useGT();",
    "const selectPreview",
    `
  const enabled = useAudioChoice() !== "off";
  return { device: enabled, onDevice: enabled, grantId: enabled ? "th2-local" : null,
    environmentId: null, prepared: null, cloudProvider: undefined, cloudModel: undefined, label: enabled ? "Whisper" : null };
}

`,
  );
  source = splice(source, "  const m = useStableCallback(useMessages());", "  const destination =");
  source = splice(
    source,
    "  const draftCapabilities =",
    "  const clientSettings =",
    "  const cleanupPrepared = null;\n",
  );
  source = splice(
    source,
    "  const retryingDictation =",
    "  const busyElsewhere =",
    "  const rawAudio = false;\n",
  );
  source = splice(
    source,
    "  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes",
    "  const previousOwnerRef =",
    "  const currentStatus = null as EnvironmentSpeechStatus | null;\n",
  );
  source = splice(
    source,
    "      attachRecording: rawAudio",
    "      label: latestRef",
    "      attachRecording: null,\n",
  );
  source = splice(
    source,
    "  // `modelId` is passed",
    "  const { inline: inlineSetup",
    `
  const start = useStableCallback(async () => {
    if (!grantId || latestRef.current.input.disabled || !destinationSession ||
        voiceInputBlocksSubmission(destinationSession.state)) return;
    await destinationSession.start(createTarget());
  });
  const destinationReady = Boolean(grantId && destinationSession && window.th2?.startVoice);
`,
  );
  source = splice(
    source,
    "      retryCatalog:",
    "    // Progress of a model",
    `
      retryCatalog: null, download: async () => {}, cancelDownload: async () => {}, startRecording: start,
    },
`,
  );
  source = splice(
    source,
    "    prewarm: useStableCallback",
    "    submitAfterDictation,",
    "    prewarm: () => {},\n",
  );
  return source
    .replace(
      "() => session?.ownerChanged(latestRef.current.input.ownerKey), [session]",
      "() => { if (session?.ownerKey === input.ownerKey) session.cancel(); }, [session, input.ownerKey]",
    )
    .replace('typeof AudioWorkletNode !== "undefined"', 'typeof AudioContext !== "undefined"');
}

function settings(source) {
  source = splice(source, "function DictionaryEditor(", "function AdvancedGroup(");
  source = splice(source, "function SpeechModelBrowser(", "function TranscriptionTest(");
  source = splice(source, "          <ModelBenchmarks", "          {downloading ? (");
  source = splice(source, "  const [rawAudio, setRawAudio]", "  const messages =");
  source = splice(
    source,
    "  const cleanupEnabled = useCleanupGrant()",
    "  const [microphones,",
    `
  const settings = useClientSettings();
  const destination = useVoiceTranscriptionDestination();
  const environmentId = usePrimaryEnvironmentId();
`,
  );
  source = splice(source, "  const localDefaultPrepared =", "  const microphoneRefreshId =");
  source = splice(
    source,
    "  const modelStatus = catalog.status;",
    "  const order = microphoneOrder(settings);",
  );
  source = splice(
    source,
    "  const environmentChoices =",
    '      <SettingsSection id="voice-transcription"',
    `
  const advancedTargetIds = ["voice-input", "voice-microphone", "microphone-test", "dictation-shortcut-mode"];
  return (
    <SettingsPageContainer>
`,
  );
  source = splice(
    source,
    "          description={\n            destination.environmentId",
    "        <AdvancedSettings targetIds=",
    `
          description="TH2_WHISPER_CLI · TH2_WHISPER_MODEL · 60 s"
          control={
            <Select value={destination.device ? DEVICE : OFF}
              onValueChange={(value) => {
                if (value === OFF || value === DEVICE)
                  chooseAudioDestination(value === DEVICE ? {kind: "device"} : null);
              }}>
              <SelectTrigger size="sm" aria-label={gt\`Transcribe with\`}><SelectValue>
                {destination.device ? "Whisper" : gt\`Off\`}
              </SelectValue></SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value={OFF}><T>Off</T></SelectItem>
                <SelectItem value={DEVICE}><LaptopIcon /> Whisper</SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        {destination.device && <TranscriptionTest environmentId={environmentId}
          projectId={null} projectName={null} hidden={false}
          card={{model: {name: "Whisper", active: true, state: "local", size: 0}}} />}
`,
  );
  source = splice(
    source,
    "          <AdvancedGroup title={gt`Recognition`}",
    "        </AdvancedSettings>",
  );
  return 'import { usePrimaryEnvironmentId } from "../../state/environments";\n' + source;
}

function microphoneTest(source) {
  source = source
    .replace(
      "worklet?: AudioWorkletNode;",
      "worklet?: ScriptProcessorNode; releaseVoice?: () => void;",
    )
    .replace(
      "const stream = await requestMicrophone(microphoneId);",
      `
    const test = startTestVoice();
    current.releaseVoice = test.release;
    await test.ready;
    if (capture.current !== current) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: microphoneId ? {deviceId: {exact: microphoneId}} : true
    });`,
    )
    .replace("capture.current = null;", "capture.current = null; current.releaseVoice?.();")
    .replace("typeof AudioWorkletNode", "typeof AudioContext")
    .replace(
      'if (recorder.state !== "inactive") recorder.stop();',
      'if (recorder.state !== "inactive") recorder.stop(); else { releaseCapture(); setPhase("idle"); }',
    )
    .replace(
      "current.worklet?.port.close();",
      "if (current.worklet) current.worklet.onaudioprocess = null;",
    )
    .replace(
      "    () => () => {\n      releaseCapture();",
      `    () => {
      const hide = () => {
        if (!capture.current) return;
        releaseCapture();
        setPhase("idle");
      };
      window.addEventListener("pagehide", hide);
      return () => {
      window.removeEventListener("pagehide", hide);
      releaseCapture();
      };`,
    )
    .replace('worklet.port.postMessage("start", []);', "")
    .replace("recordingUrl.current = URL.createObjectURL(blob);", "")
    .replace("url: recordingUrl.current", "url: blob")
    .replace("key={recording.url}", "")
    .replace("url: string; duration:", "url: Blob; duration:")
    .replace("src: string; duration:", "src: Blob; duration:");
  source = splice(
    source,
    "      await context.audioWorklet",
    "      context.createMediaStreamSource",
    `
      const worklet = context.createScriptProcessor(2048, 1, 1);
      current.worklet = worklet;
      worklet.onaudioprocess = (event) => {
        if (capture.current !== current) return;
        const block = event.inputBuffer.getChannelData(0);
        let energy = 0;
        for (const sample of block) energy += sample * sample;
        setLevel(Math.min(1, Math.sqrt(energy / block.length) * 6));
      };
`,
  );
  source = splice(
    source,
    "  const audio = useRef<HTMLAudioElement>",
    "  const progress =",
    `
    const {playing, position, failed, togglePlayback, seek} = useTestPlayback(src);
`,
  );
  source = splice(source, "  const togglePlayback = async", "      <Button", "  return (<>\n");
  source = splice(
    source,
    "            if (audio.current)",
    "          }}",
    "            seek(next);\n",
  );
  source = splice(source, "  const recordingUrl =", "  const releaseCapture =");
  source = source
    .replaceAll("if (recordingUrl.current) URL.revokeObjectURL(recordingUrl.current);", "")
    .replace("recordingUrl.current = null;", "");
  return `import { startTestVoice, useTestPlayback } from ${local("./voice.tsx")};\n` + source;
}

export function voiceSource(path, source) {
  if (path.endsWith("/components/settings/MicrophoneTest.tsx")) return microphoneTest(source);
  if (path.endsWith("/speech/voiceInputSession.ts")) return session(source);
  if (path.endsWith("/speech/useEnvironmentSpeechInput.ts")) return input(source);
  if (path.endsWith("/components/settings/VoiceSettingsPanel.tsx")) return settings(source);
  if (path.endsWith("/components/settings/ReadAloudSettingsSection.tsx")) {
    source = splice(
      source,
      "function LocalSpeechModel(",
      "export function ReadAloudSettingsSection(",
    );
    source = splice(
      source,
      "  const { environments } = useEnvironments();",
      "  const [systemVoices,",
    )
      .replace(
        "const settings = useClientSettings((value) => value.readAloud);",
        `
        const saved = useClientSettings((value) => value.readAloud);
        const settings = {...saved, provider: saved.provider === "system" ? "system" : "off", environmentId: null};`,
      )
      .replace(
        "speechSynthesis.getVoices()",
        "speechSynthesis.getVoices().filter(v => v.localService)",
      );
    source = splice(
      source,
      "  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch speech",
      "  const modelEntry =",
    );
    source = splice(
      source,
      "  const modelEntry = catalog.models.find",
      "  return (\n    <SettingsSection id=",
      `
      const voices = systemVoices.map(voice => ({id: voice.voiceURI, name: voice.name}));
      const source = settings.provider;
`,
    );
    source = splice(
      source,
      "                  else {\n                    const [provider,",
      "                }}",
    );
    source = splice(
      source,
      '                      {settings.provider === "local" ?',
      '                        ) : settings.provider === "system" ?',
      `
                      <SpeechProviderIcon provider={settings.provider} />
                      <span className="truncate">
                        {settings.provider === "system" ?
`,
    ).replace('                        ) : settings.provider === "system" ?', "");
    source = splice(
      source,
      "                  {environments.length > 0",
      "                </SelectPopup>",
    );
    source = splice(
      source,
      "              {cloudProvider && selectedEnvironment",
      "            </div>\n          }\n        />",
    );
    source = splice(
      source,
      "      {pendingCloud && pendingEnvironment",
      '      {settings.provider === "off"',
    );
    source = splice(
      source,
      "          {prepared && localModels",
      '          {(settings.provider === "system"',
    );
    source = splice(
      source,
      '          {(settings.provider === "system" ||',
      "            <SettingsRow",
      '          {settings.provider === "system" && (\n',
    );
    source = splice(
      source,
      "          {prepared && catalog.wordTimingModel",
      "          <SettingsRow",
    );
    source = splice(
      source,
      "            keyMissing && cloudProvider ?",
      "          }\n          control=",
      "            gt`System voices`\n",
    );
    return source;
  }
  if (path.endsWith("/speech/readAloud.ts")) {
    source = splice(
      source,
      "  utterance.voice =",
      "  let done:",
      `
      const voices = speechSynthesis.getVoices().filter(v => v.localService);
      const selected = voices.find(v => v.voiceURI === voice) ??
        voices.find(v => v.lang === utterance.lang) ?? voices.find(v => v.default) ?? voices[0];
      if (!selected) throw Error("No local voice available");
      utterance.voice = selected;
`,
    );
    return splice(
      source,
      "// Each one moves",
      "  getMessages,",
      `
      export const warmReadAloud = () => {};
      export const readAloudController = createReadAloudController(async (text, settings) => {
        if (settings.provider !== "system") throw Error("Only local voices are available");
        return systemPlayback(text, settings.voice, settings.speed, settings.language);
      },
`,
    );
  }
  return source;
}
