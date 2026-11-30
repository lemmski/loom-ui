import { getRuntimeStats } from "@loom-ui/core/internal";
import { mount, type LoomNode } from "@loom-ui/dom";
import { attachInspector } from "@loom-ui/inspect";

export interface SearchWidgetProps {
  search: (query: string, signal: AbortSignal) => Promise<string[]>;
  initialQuery?: string;
}

export type SearchWidgetComponent = (props: SearchWidgetProps) => LoomNode;

interface DeferredRequest {
  query: string;
  signal: AbortSignal;
  resolve: (rows: string[]) => void;
  reject: (err: Error) => void;
}

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function assertNonNull<T>(value: T | null | undefined, message: string): asserts value is T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
}

function setSearchInput(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/**
 * Independent automated acceptance check for Task 02 (Stale Async Search Result).
 * Runs identically against both `starter/index.tsx` and `reference/index.tsx`.
 */
export async function verifyStaleSearchResult(
  Component: SearchWidgetComponent
): Promise<void> {
  const baselineResources = getRuntimeStats().activeResources;
  const requests: DeferredRequest[] = [];

  const search = (query: string, signal: AbortSignal): Promise<string[]> =>
    new Promise<string[]>((resolve, reject) => {
      requests.push({ query, signal, resolve, reject });
    });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const inspector = attachInspector({ exposeGlobal: false, maxTraceEvents: 200 });

  const dispose = mount(() => Component({ search }), container);

  const readItems = (): string[] =>
    Array.from(container.querySelectorAll('[data-testid="search-item"]')).map(
      (el) => el.textContent ?? ""
    );
  const readStatus = (): string =>
    container.querySelector('[data-testid="search-status"]')?.textContent?.trim() ?? "";
  const readError = (): string =>
    container.querySelector('[data-testid="search-error"]')?.textContent?.trim() ?? "";

  try {
    const input = container.querySelector<HTMLInputElement>('[data-testid="search-input"]');
    assertNonNull(input, "Missing input[data-testid=search-input]");

    await flushMicrotasks();
    check(requests.length === 0, "Empty initial query should not start a search request");
    check(readStatus() === "idle", `Expected initial status "idle", got "${readStatus()}"`);

    // 1. Type "lo" (req 0), then quickly type "loom" (req 1)
    setSearchInput(input, "lo");
    await flushMicrotasks();
    check(requests.length === 1, `Expected 1 request for "lo", got ${requests.length}`);

    setSearchInput(input, "loom");
    await flushMicrotasks();
    check(requests.length === 2, `Expected 2 requests after typing "loom", got ${requests.length}`);
    check(
      requests[0]!.signal.aborted === true,
      'Previous in-flight request for "lo" MUST be aborted when query changes to "loom"'
    );

    // 2. Newer request ("loom") resolves first
    requests[1]!.resolve(["loom-core", "loom-dom"]);
    await flushMicrotasks();
    check(readStatus() === "success", `Expected status "success", got "${readStatus()}"`);
    check(
      JSON.stringify(readItems()) === JSON.stringify(["loom-core", "loom-dom"]),
      `Expected ["loom-core","loom-dom"], got ${JSON.stringify(readItems())}`
    );

    // 3. Stale earlier request ("lo") resolves late (ignoring AbortSignal) -> MUST be discarded!
    requests[0]!.resolve(["stale-lo-result"]);
    await flushMicrotasks();
    check(
      JSON.stringify(readItems()) === JSON.stringify(["loom-core", "loom-dom"]),
      `Stale resolution overwrote newer results with ${JSON.stringify(readItems())}`
    );
    check(readStatus() === "success", `Expected status to stay "success", got "${readStatus()}"`);

    // 4. Stale rejection MUST also be discarded after a newer request succeeds
    setSearchInput(input, "bad");
    await flushMicrotasks();
    const staleRejectReq = requests[requests.length - 1]!;

    setSearchInput(input, "good");
    await flushMicrotasks();
    const freshReq = requests[requests.length - 1]!;
    check(staleRejectReq.signal.aborted === true, "Prior request should abort before fresh fetch");

    freshReq.resolve(["good-hit"]);
    await flushMicrotasks();
    staleRejectReq.reject(new Error("stale network timeout"));
    await flushMicrotasks();

    check(readStatus() === "success", `Stale rejection overwrote status to "${readStatus()}"`);
    check(readError() === "", `Stale rejection populated error "${readError()}"`);
    check(
      JSON.stringify(readItems()) === JSON.stringify(["good-hit"]),
      `Expected ["good-hit"], got ${JSON.stringify(readItems())}`
    );

    // 5. Clearing input aborts in-flight fetch and returns to idle
    setSearchInput(input, "pending-clear");
    await flushMicrotasks();
    const clearReq = requests[requests.length - 1]!;
    setSearchInput(input, "   ");
    await flushMicrotasks();
    check(clearReq.signal.aborted === true, "Clearing query must abort in-flight request");
    check(readStatus() === "idle", `Expected "idle" after clearing query, got "${readStatus()}"`);
    check(readItems().length === 0, "Expected empty results after clearing query");

    // 6. Unmount aborts in-flight request and suppresses post-unmount state writes
    setSearchInput(input, "unmount-race");
    await flushMicrotasks();
    const unmountReq = requests[requests.length - 1]!;

    dispose();
    check(unmountReq.signal.aborted === true, "Unmounting widget MUST abort in-flight request");
    check(
      getRuntimeStats().activeResources === baselineResources,
      `Expected activeResources=${baselineResources} after unmount, got ${getRuntimeStats().activeResources}`
    );

    const writesBeforeSettle = inspector
      .trace()
      .events.filter((e) => e.kind === "signal:write").length;

    unmountReq.resolve(["zombie-after-unmount"]);
    await flushMicrotasks();

    const writesAfterSettle = inspector
      .trace()
      .events.filter((e) => e.kind === "signal:write").length;
    check(
      writesAfterSettle === writesBeforeSettle,
      `Post-unmount resolution performed ${writesAfterSettle - writesBeforeSettle} signal write(s)`
    );
  } finally {
    dispose();
    inspector.detach();
    container.remove();
  }
}
