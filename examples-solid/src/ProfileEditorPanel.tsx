import { Show, type JSX } from "solid-js";
import {
  applyRawHtml,
  batch,
  bindChecked,
  binding,
  bindValue,
  computed,
  effect,
  onCleanup,
  rawHtml,
  signal,
  type RawHtmlValue,
  type Writable,
} from "@loom-ui/solid";

interface ProfileDefaults {
  readonly displayName: string;
  readonly handle: string;
  readonly bio: string;
  readonly role: string;
  readonly emailAlerts: boolean;
  readonly hourlyRate: number;
  readonly alertChannel: string;
}

const DEFAULTS: ProfileDefaults = {
  displayName: "Ada Lovelace",
  handle: "ada_lovelace",
  bio: "Building fine-grained SolidJS UI with explicit capabilities.",
  role: "engineer",
  emailAlerts: true,
  hourlyRate: 125,
  alertChannel: "ops-alerts",
};

const ROLE_LABELS: Record<string, string> = {
  engineer: "Staff Engineer",
  designer: "Product Designer",
  lead: "Engineering Lead",
  researcher: "Systems Researcher",
};

type NumericParseResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: "empty" | "incomplete" | "invalid"; readonly message: string };

function parseHourlyRate(draft: string): NumericParseResult {
  const trimmed = draft.trim();
  if (trimmed === "") {
    return { ok: false, reason: "empty", message: "Enter an hourly rate." };
  }
  if (trimmed === "-" || trimmed === "." || trimmed === "-." || trimmed.endsWith(".")) {
    return {
      ok: false,
      reason: "incomplete",
      message: "Keep typing to complete the decimal number.",
    };
  }
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, reason: "invalid", message: "Rate must be a valid decimal number." };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 10000) {
    return { ok: false, reason: "invalid", message: "Rate must be between 0 and 10,000 USD." };
  }
  return { ok: true, value };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface CommittedProfile {
  readonly displayName: string;
  readonly handle: string;
  readonly bio: string;
  readonly role: string;
  readonly emailAlerts: boolean;
  readonly hourlyRate: number;
  readonly alertChannel: string;
}

function AdvancedNotificationsPanel(props: {
  alertChannel: Writable<string>;
  onLifecycleChange: () => void;
}): JSX.Element {
  const pingCount = signal(0, { name: "advancedPingCount" });

  effect(
    () => {
      void props.alertChannel.get();
      void pingCount.get();
    },
    { name: "advancedPanelWatcher" }
  );

  onCleanup(() => {
    queueMicrotask(() => props.onLifecycleChange());
  });

  void bindValue;

  return (
    <div class="panel-inset" data-testid="advanced-panel">
      <div class="field">
        <label for="solid-alert-channel">Alert Channel (owned &lt;Show&gt; subtree)</label>
        <input
          id="solid-alert-channel"
          type="text"
          data-testid="input-alert-channel"
          use:bindValue={props.alertChannel}
        />
      </div>
      <div class="btn-row">
        <button
          type="button"
          data-testid="advanced-ping-btn"
          onClick={() => pingCount.update((n) => n + 1)}
        >
          Send Test Ping ({pingCount.get()})
        </button>
        <span class="pill accent" data-testid="advanced-channel-pill">
          #{props.alertChannel.get()}
        </span>
      </div>
    </div>
  );
}

export function ProfileEditorPanel(props: { onStatsHint?: () => void }): JSX.Element {
  const displayName = signal<string>(DEFAULTS.displayName, { name: "displayName" });
  const handleRaw = signal<string>(DEFAULTS.handle, { name: "handleRaw" });
  const bio = signal<string>(DEFAULTS.bio, { name: "bio" });
  const role = signal<string>(DEFAULTS.role, { name: "role" });
  const emailAlerts = signal<boolean>(DEFAULTS.emailAlerts, { name: "emailAlerts" });
  const hourlyRateDraft = signal<string>(String(DEFAULTS.hourlyRate), { name: "hourlyRateDraft" });
  const committedRate = signal<number>(DEFAULTS.hourlyRate, { name: "committedRate" });
  const showAdvanced = signal<boolean>(false, { name: "showAdvanced" });
  const alertChannel = signal<string>(DEFAULTS.alertChannel, { name: "alertChannel" });
  const submitted = signal<CommittedProfile | null>(null, { name: "submittedProfile" });

  // Explicit normalizing binding() adapter — strips invalid chars & normalizes lowercase @handle
  const handleBinding = binding<string>({
    name: "handleBinding",
    get: () => `@${handleRaw.get()}`,
    set: (next: string) => {
      const normalized = next
        .trim()
        .replace(/^@+/, "")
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
    () =>
      displayName.get().trim().length < 2 ? "Display name must be at least 2 characters." : null,
    { name: "nameError" }
  );

  const handleError = computed<string | null>(
    () => (handleRaw.get().length < 2 ? "Handle must contain at least 2 letters or digits." : null),
    { name: "handleError" }
  );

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

  // Branded RawHtmlValue rendered strictly via use:applyRawHtml
  const trustedBadgeHtml = computed<RawHtmlValue>(
    () =>
      rawHtml(
        `<strong>${escapeHtml(displayName.get())}</strong> <span class="pill accent">${escapeHtml(
          ROLE_LABELS[role.get()] ?? role.get()
        )}</span>`
      ),
    { name: "trustedBadgeHtml" }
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

  void [bindValue, bindChecked, applyRawHtml];

  return (
    <section class="card" id="profile-panel" data-testid="profile-panel">
      <h2 class="card-title">
        <span>1. Profile Editor</span>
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
      <p class="section-subtitle">
        <code>use:bindValue</code>, <code>use:bindChecked</code>, normalizing <code>binding()</code>
        , numeric draft, native reset, caret clamping, XSS escaping, branded <code>rawHtml</code>,
        and <code>&lt;Show&gt;</code> disposal.
      </p>

      <form id="solid-profile-form" data-testid="profile-form" onSubmit={onSubmit}>
        <div class="field-grid">
          <div class="field">
            <label for="solid-display-name">Display Name</label>
            <input
              id="solid-display-name"
              data-testid="input-display-name"
              type="text"
              ref={(el) => {
                el.defaultValue = DEFAULTS.displayName;
              }}
              use:bindValue={displayName}
            />
            <Show when={nameError.get()}>
              {(err) => (
                <span class="field-error" data-testid="error-display-name">
                  {err()}
                </span>
              )}
            </Show>
          </div>

          <div class="field">
            <label for="solid-handle">Normalized Handle (binding adapter)</label>
            <input
              id="solid-handle"
              data-testid="input-handle"
              type="text"
              ref={(el) => {
                el.defaultValue = `@${DEFAULTS.handle}`;
              }}
              use:bindValue={handleBinding}
            />
            <Show when={handleError.get()}>
              {(err) => (
                <span class="field-error" data-testid="error-handle">
                  {err()}
                </span>
              )}
            </Show>
          </div>
        </div>

        <div class="field" style={{ "margin-top": "10px" }}>
          <label for="solid-bio">Bio (HTML-escaped text)</label>
          <textarea
            id="solid-bio"
            data-testid="input-bio"
            rows={2}
            ref={(el) => {
              el.defaultValue = DEFAULTS.bio;
            }}
            use:bindValue={bio}
          />
        </div>

        <div class="field-grid">
          <div class="field">
            <label for="solid-role">Role</label>
            <select id="solid-role" data-testid="select-role" use:bindValue={role}>
              <option value="engineer" selected>
                Staff Engineer
              </option>
              <option value="designer">Product Designer</option>
              <option value="lead">Engineering Lead</option>
              <option value="researcher">Systems Researcher</option>
            </select>
          </div>

          <div class="field">
            <label for="solid-hourly-rate">Hourly Rate USD (numeric draft)</label>
            <input
              id="solid-hourly-rate"
              data-testid="input-hourly-rate"
              type="text"
              ref={(el) => {
                el.defaultValue = String(DEFAULTS.hourlyRate);
              }}
              use:bindValue={hourlyRateDraft}
              onBlur={commitRateIfValid}
            />
            <span class="field-hint" data-testid="draft-pill">
              Draft: &quot;{hourlyRateDraft.get()}&quot;
            </span>
          </div>
        </div>

        <label class="checkbox-row">
          <input
            type="checkbox"
            data-testid="checkbox-alerts"
            ref={(el) => {
              el.defaultChecked = DEFAULTS.emailAlerts;
            }}
            use:bindChecked={emailAlerts}
          />
          <span>Email notifications enabled</span>
          <span class="pill" data-testid="alerts-pill">
            Alerts: {emailAlerts.get() ? "On" : "Off"}
          </span>
          <span class="pill ok" data-testid="committed-rate-pill">
            ${committedRate.get()}/hr
          </span>
        </label>

        <div class="btn-row">
          <button type="submit" class="primary" data-testid="btn-submit" disabled={!isValid.get()}>
            Save Profile
          </button>
          <button type="reset" data-testid="btn-native-reset">
            Native Reset
          </button>
          <button type="button" data-testid="btn-programmatic-reset" onClick={programmaticReset}>
            Programmatic Reset
          </button>
          <button
            type="button"
            data-testid="btn-external-update"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => displayName.set("Grace Hopper")}
          >
            External: Grace Hopper
          </button>
          <button
            type="button"
            data-testid="btn-external-short"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => displayName.set("Ada")}
          >
            External: Ada
          </button>
        </div>
      </form>

      <div class="panel-inset">
        <div class="field-hint" style={{ "margin-bottom": "4px" }}>
          Live Summary &amp; Branded <code>rawHtml</code> Badge
        </div>
        <div data-testid="summary-line" style={{ "font-weight": 600, "margin-bottom": "6px" }}>
          {summaryLine.get()}
        </div>
        <div
          class="raw-badge-box"
          data-testid="raw-html-preview"
          use:applyRawHtml={trustedBadgeHtml.get()}
        />
        <div
          class="field-hint"
          data-testid="bio-preview"
          style={{ "margin-top": "8px", "word-break": "break-word" }}
        >
          {bio.get()}
        </div>
        <div data-testid="static-unrelated-card" class="field-hint" style={{ "margin-top": "6px" }}>
          Static anchor node (must keep === identity across edits).
        </div>
      </div>

      <div class="panel-inset">
        <label class="checkbox-row" style={{ margin: "0" }}>
          <input
            type="checkbox"
            data-testid="checkbox-advanced"
            use:bindChecked={showAdvanced}
            onChange={() => queueMicrotask(() => props.onStatsHint?.())}
          />
          <span>Mount conditional &lt;Show&gt; advanced panel</span>
        </label>
        <Show when={showAdvanced.get()}>
          <AdvancedNotificationsPanel
            alertChannel={alertChannel}
            onLifecycleChange={() => props.onStatsHint?.()}
          />
        </Show>
      </div>

      <div class="panel-inset">
        <Show
          when={submitted.get()}
          fallback={
            <span class="field-hint" data-testid="no-submit-yet">
              No saved submission yet.
            </span>
          }
        >
          {(payload) => (
            <pre class="code-box" data-testid="committed-payload">
              {JSON.stringify(payload(), null, 2)}
            </pre>
          )}
        </Show>
      </div>
    </section>
  );
}
