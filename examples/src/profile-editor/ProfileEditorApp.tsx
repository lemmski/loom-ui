import {
  batch,
  binding,
  computed,
  effect,
  onCleanup,
  signal,
  type Readable,
  type Writable,
} from "@loom-ui/core";
import { Show, type LoomNode } from "@loom-ui/dom";
import { TopNav } from "../shared/TopNav.js";

export type NumericParseResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: "empty" | "incomplete" | "invalid"; readonly message: string };

export function parseHourlyRate(raw: string): NumericParseResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, reason: "empty", message: "Enter an hourly rate." };
  }
  if (
    trimmed === "-" ||
    trimmed === "." ||
    trimmed === "-." ||
    trimmed.endsWith(".")
  ) {
    return { ok: false, reason: "incomplete", message: "Finish typing a numeric value." };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, reason: "invalid", message: "Must be a valid number." };
  }
  if (num <= 0) {
    return { ok: false, reason: "invalid", message: "Hourly rate must be greater than 0." };
  }
  return { ok: true, value: num };
}

const DEFAULTS = {
  displayName: "Ada Lovelace",
  handle: "ada_lovelace",
  bio: "Building compiler-assisted reactive UI with explicit signals.",
  role: "engineer",
  emailAlerts: true,
  hourlyRate: 125,
  alertChannel: "email",
} as const;

const ROLE_LABELS: Record<string, string> = {
  engineer: "Staff Engineer",
  designer: "Product Designer",
  lead: "Engineering Lead",
  researcher: "Systems Researcher",
};

interface SubmittedPayload {
  displayName: string;
  handle: string;
  bio: string;
  role: string;
  emailAlerts: boolean;
  hourlyRate: number;
  alertChannel: string;
}

function AdvancedSecurityPanel(props: {
  alertChannel: Writable<string>;
  displayName: Readable<string>;
  onPingCount: () => void;
}): LoomNode {
  const localPings = signal(0, { name: "advancedPanelPings" });
  const preview = computed(
    () => `Routing security alerts for ${props.displayName.get()} via ${props.alertChannel.get()}`,
    { name: "alertRoutingPreview" }
  );

  // Owned effect + window listener that MUST dispose cleanly when <Show> hides this panel.
  effect(
    () => {
      const channel = props.alertChannel.get();
      const onKey = (e: KeyboardEvent) => {
        if (e.altKey && e.key === "p") {
          localPings.update((n) => n + 1);
          props.onPingCount();
        }
      };
      window.addEventListener("keydown", onKey);
      onCleanup(() => {
        window.removeEventListener("keydown", onKey);
        void channel;
      });
    },
    { name: "advancedPanelKeyListener" }
  );

  return (
    <div class="panel-inset" data-testid="advanced-panel">
      <div class="card-title" style={{ marginBottom: "10px" }}>
        <span>Advanced Alert Preferences</span>
        <span class="pill accent" data-testid="advanced-pings">
          Pings: {localPings.get()}
        </span>
      </div>
      <div class="field">
        <label htmlFor="alert-channel">Alert Delivery Channel</label>
        <select id="alert-channel" bindValue={props.alertChannel}>
          <option value="email">Primary Email</option>
          <option value="sms">SMS Fallback</option>
          <option value="webhook">Signed Webhook</option>
        </select>
      </div>
      <p class="field-hint" data-testid="advanced-preview">
        {preview.get()}
      </p>
      <div class="btn-row" style={{ marginTop: "10px" }}>
        <button
          type="button"
          data-testid="advanced-ping-btn"
          onClick={() => {
            localPings.update((n) => n + 1);
            props.onPingCount();
          }}
        >
          Send Test Alert
        </button>
      </div>
    </div>
  );
}

export function ProfileEditorApp(): LoomNode {
  const displayName = signal<string>(DEFAULTS.displayName, { name: "displayName" });
  const handleRaw = signal<string>(DEFAULTS.handle, { name: "handleRaw" });
  const bio = signal<string>(DEFAULTS.bio, { name: "bio" });
  const role = signal<string>(DEFAULTS.role, { name: "role" });
  const emailAlerts = signal<boolean>(DEFAULTS.emailAlerts, { name: "emailAlerts" });

  // Numeric draft pattern (§5.6): draft string never fought on intermediate typing.
  const hourlyRateDraft = signal<string>(String(DEFAULTS.hourlyRate), { name: "hourlyRateDraft" });
  const committedRate = signal<number>(DEFAULTS.hourlyRate, { name: "committedRate" });

  // Conditional panel state
  const showAdvanced = signal<boolean>(false, { name: "showAdvanced" });
  const alertChannel = signal<string>(DEFAULTS.alertChannel, { name: "alertChannel" });
  const totalAlertPings = signal<number>(0, { name: "totalAlertPings" });
  const submitted = signal<SubmittedPayload | null>(null, { name: "submittedPayload" });

  // Explicit two-way binding adapter (§1.1, §5.1): normalizes @handle cleanly.
  const handleBinding = binding<string>({
    name: "handleBinding",
    get: () => `@${handleRaw.get()}`,
    set: (next) => {
      const normalized = next
        .replace(/^@+/, "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "");
      handleRaw.set(normalized);
    },
  });

  const hourlyRateParsed = computed<NumericParseResult>(
    () => parseHourlyRate(hourlyRateDraft.get()),
    { name: "hourlyRateParsed" }
  );

  const nameError = computed<string | null>(
    () => (displayName.get().trim().length < 2 ? "Display name must be at least 2 characters." : null),
    { name: "nameError" }
  );

  const handleError = computed<string | null>(
    () => (handleRaw.get().length < 2 ? "Handle must contain at least 2 letters or digits." : null),
    { name: "handleError" }
  );

  const bioCharCount = computed<number>(() => bio.get().length, { name: "bioCharCount" });

  const isDirty = computed<boolean>(
    () =>
      displayName.get() !== DEFAULTS.displayName ||
      handleRaw.get() !== DEFAULTS.handle ||
      bio.get() !== DEFAULTS.bio ||
      role.get() !== DEFAULTS.role ||
      emailAlerts.get() !== DEFAULTS.emailAlerts ||
      hourlyRateDraft.get() !== String(DEFAULTS.hourlyRate),
    { name: "isDirty" }
  );

  const isValid = computed<boolean>(
    () => nameError.get() === null && handleError.get() === null && hourlyRateParsed.get().ok,
    { name: "isValid" }
  );

  const summaryLine = computed<string>(
    () => `${displayName.get()} (@${handleRaw.get()}) · ${ROLE_LABELS[role.get()] ?? role.get()}`,
    { name: "summaryLine" }
  );

  const commitRateIfValid = (): void => {
    const parsed = hourlyRateParsed.peek();
    if (parsed.ok) {
      committedRate.set(parsed.value);
    }
  };

  const programmaticReset = (): void => {
    batch(() => {
      displayName.set(DEFAULTS.displayName);
      handleRaw.set(DEFAULTS.handle);
      bio.set(DEFAULTS.bio);
      role.set(DEFAULTS.role);
      emailAlerts.set(DEFAULTS.emailAlerts);
      hourlyRateDraft.set(String(DEFAULTS.hourlyRate));
      committedRate.set(DEFAULTS.hourlyRate);
      alertChannel.set(DEFAULTS.alertChannel);
      submitted.set(null);
    });
  };

  const applyExternalUpdate = (): void => {
    displayName.set("Grace Hopper");
  };

  const applyShortExternalUpdate = (): void => {
    displayName.set("Ada");
  };

  const onSubmit = (e: SubmitEvent): void => {
    e.preventDefault();
    const parsed = hourlyRateParsed.peek();
    if (!isValid.peek() || !parsed.ok) {
      return;
    }
    batch(() => {
      committedRate.set(parsed.value);
      submitted.set({
        displayName: displayName.peek().trim(),
        handle: `@${handleRaw.peek()}`,
        bio: bio.peek(),
        role: role.peek(),
        emailAlerts: emailAlerts.peek(),
        hourlyRate: parsed.value,
        alertChannel: alertChannel.peek(),
      });
    });
  };

  return (
    <div>
      <TopNav active="profile-editor" />
      <main class="page">
        <section class="page-header">
          <h1>Profile Editor</h1>
          <p>
            Explicit two-way bindings, a normalizing <code>binding()</code> adapter, numeric draft
            validation, native &amp; programmatic form reset, HTML-safe text rendering, and
            conditional <code>&lt;Show&gt;</code> disposal.
          </p>
        </section>

        <div class="grid-2">
          <section class="card">
            <h2 class="card-title">
              <span>Account Settings</span>
              <span class="btn-row">
                <span
                  class="pill"
                  classList={{ warn: isDirty.get(), ok: !isDirty.get() }}
                  data-testid="dirty-badge"
                >
                  {isDirty.get() ? "Unsaved changes" : "Clean"}
                </span>
                <span
                  class="pill"
                  classList={{ ok: isValid.get(), err: !isValid.get() }}
                  data-testid="valid-badge"
                >
                  {isValid.get() ? "Valid" : "Needs attention"}
                </span>
              </span>
            </h2>

            <form id="profile-form" data-testid="profile-form" onSubmit={onSubmit}>
              <div class="field-grid">
                <div class="field">
                  <label htmlFor="display-name">Display Name</label>
                  <input
                    id="display-name"
                    data-testid="input-display-name"
                    type="text"
                    defaultValue={DEFAULTS.displayName}
                    bindValue={displayName}
                  />
                  <Show when={() => nameError.get()}>
                    {(err) => (
                      <span class="field-error" data-testid="error-display-name">
                        {err.get()}
                      </span>
                    )}
                  </Show>
                </div>

                <div class="field">
                  <label htmlFor="profile-handle">Normalized Handle (binding adapter)</label>
                  <input
                    id="profile-handle"
                    data-testid="input-handle"
                    type="text"
                    defaultValue={`@${DEFAULTS.handle}`}
                    bindValue={handleBinding}
                  />
                  <span class="field-hint">
                    Lowercase letters, numbers, <code>_</code>, and <code>-</code> only.
                  </span>
                  <Show when={() => handleError.get()}>
                    {(err) => (
                      <span class="field-error" data-testid="error-handle">
                        {err.get()}
                      </span>
                    )}
                  </Show>
                </div>
              </div>

              <div class="field" style={{ marginTop: "14px" }}>
                <label htmlFor="profile-bio">Bio (HTML-escaped text)</label>
                <textarea
                  id="profile-bio"
                  data-testid="input-bio"
                  rows={3}
                  defaultValue={DEFAULTS.bio}
                  bindValue={bio}
                />
                <span class="field-hint" data-testid="bio-char-count">
                  Characters: {bioCharCount.get()}
                </span>
              </div>

              <div class="field-grid">
                <div class="field">
                  <label htmlFor="profile-role">Role</label>
                  <select id="profile-role" data-testid="select-role" bindValue={role}>
                    <option value="engineer" selected>
                      Staff Engineer
                    </option>
                    <option value="designer">Product Designer</option>
                    <option value="lead">Engineering Lead</option>
                    <option value="researcher">Systems Researcher</option>
                  </select>
                </div>

                <div class="field">
                  <label htmlFor="hourly-rate">Hourly Rate USD (numeric draft)</label>
                  <input
                    id="hourly-rate"
                    data-testid="input-hourly-rate"
                    type="text"
                    inputMode="decimal"
                    defaultValue={String(DEFAULTS.hourlyRate)}
                    bindValue={hourlyRateDraft}
                    onBlur={commitRateIfValid}
                  />
                  <span class="field-hint" data-testid="rate-status">
                    {(() => {
                      const res = hourlyRateParsed.get();
                      return res.ok
                        ? `Parsed: $${res.value.toFixed(2)} (committed: $${committedRate.get().toFixed(2)})`
                        : `${res.reason.toUpperCase()}: ${res.message} (committed stays $${committedRate.get().toFixed(2)})`;
                    })()}
                  </span>
                </div>
              </div>

              <div class="checkbox-row">
                <input
                  id="email-alerts"
                  data-testid="checkbox-alerts"
                  type="checkbox"
                  defaultChecked={DEFAULTS.emailAlerts}
                  bindChecked={emailAlerts}
                />
                <label htmlFor="email-alerts">Receive release &amp; security email alerts</label>
              </div>

              <div class="checkbox-row">
                <input
                  id="toggle-advanced"
                  data-testid="checkbox-advanced"
                  type="checkbox"
                  bindChecked={showAdvanced}
                />
                <label htmlFor="toggle-advanced">
                  Show Advanced Alert Preferences (<code>&lt;Show&gt;</code> mounted subtree)
                </label>
              </div>

              <Show when={showAdvanced}>
                <AdvancedSecurityPanel
                  alertChannel={alertChannel}
                  displayName={displayName}
                  onPingCount={() => totalAlertPings.update((n) => n + 1)}
                />
              </Show>

              <div class="btn-row" style={{ marginTop: "18px" }}>
                <button
                  type="submit"
                  class="primary"
                  data-testid="btn-submit"
                  disabled={!isValid.get()}
                >
                  Save Profile
                </button>
                <button type="reset" data-testid="btn-native-reset">
                  Native Form Reset
                </button>
                <button
                  type="button"
                  data-testid="btn-programmatic-reset"
                  onClick={programmaticReset}
                >
                  Programmatic Reset
                </button>
                <button
                  type="button"
                  data-testid="btn-external-update"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={applyExternalUpdate}
                >
                  External Name Update
                </button>
                <button
                  type="button"
                  data-testid="btn-external-short"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={applyShortExternalUpdate}
                >
                  Short External Update
                </button>
              </div>
            </form>
          </section>

          <aside class="card" aria-live="polite">
            <h2 class="card-title">
              <span>Live Profile Summary</span>
              <span class="pill accent" data-testid="committed-rate-pill">
                ${committedRate.get()}/hr
              </span>
            </h2>

            <p style={{ fontWeight: 650, margin: "0 0 8px" }} data-testid="summary-line">
              {summaryLine.get()}
            </p>

            <div class="panel-inset" style={{ marginTop: "8px", marginBottom: "14px" }}>
              <div class="field-hint" style={{ marginBottom: "4px" }}>
                Bio Preview (strictly HTML-escaped):
              </div>
              <div data-testid="bio-preview">{bio.get()}</div>
            </div>

            <div class="stats-strip">
              <span class="pill" data-testid="alerts-pill">
                Alerts: {emailAlerts.get() ? "On" : "Off"}
              </span>
              <span class="pill" data-testid="draft-pill">
                Draft: "{hourlyRateDraft.get()}"
              </span>
              <span class="pill" data-testid="pings-total-pill">
                Test Alerts Sent: {totalAlertPings.get()}
              </span>
            </div>

            <div data-testid="static-unrelated-card" class="panel-inset">
              <strong>Static Workspace Notice</strong>
              <p class="field-hint" style={{ margin: "4px 0 0" }}>
                This static card never re-renders when reactive fields above change.
              </p>
            </div>

            <Show
              when={submitted}
              fallback={
                <p class="field-hint" style={{ marginTop: "14px" }} data-testid="no-submit-yet">
                  Submit the form to view the committed payload.
                </p>
              }
            >
              {(payload) => (
                <div style={{ marginTop: "14px" }}>
                  <div class="field-hint" style={{ marginBottom: "6px" }}>
                    Committed Payload:
                  </div>
                  <pre class="code-box" data-testid="committed-payload">
                    {JSON.stringify(payload.get(), null, 2)}
                  </pre>
                </div>
              )}
            </Show>
          </aside>
        </div>
      </main>
    </div>
  );
}
