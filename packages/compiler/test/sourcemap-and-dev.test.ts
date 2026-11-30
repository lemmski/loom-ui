import { describe, expect, it } from "vitest";
import { compileLoom } from "../src/index.js";

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlqSegment(segment: string): number[] {
  const values: number[] = [];
  let result = 0;
  let shift = 0;
  for (let i = 0; i < segment.length; i++) {
    const digit = VLQ_CHARS.indexOf(segment[i]!);
    if (digit === -1) {
      throw new Error(`Invalid VLQ char: ${segment[i]}`);
    }
    const cont = (digit & 32) !== 0;
    result += (digit & 31) << shift;
    if (cont) {
      shift += 5;
    } else {
      const negative = (result & 1) === 1;
      const val = result >> 1;
      values.push(negative ? -val : val);
      result = 0;
      shift = 0;
    }
  }
  return values;
}

interface DecodedMapping {
  genLine: number; // 1-based
  genColumn: number; // 0-based
  origLine: number; // 1-based
  origColumn: number; // 0-based
}

function decodeMappings(mappings: string): DecodedMapping[] {
  const out: DecodedMapping[] = [];
  let origSource = 0;
  let origLine = 0;
  let origColumn = 0;
  const lines = mappings.split(";");
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let genColumn = 0;
    const line = lines[lineIdx]!;
    if (!line) continue;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const fields = decodeVlqSegment(seg);
      genColumn += fields[0] ?? 0;
      if (fields.length >= 4) {
        origSource += fields[1] ?? 0;
        origLine += fields[2] ?? 0;
        origColumn += fields[3] ?? 0;
        void origSource;
        out.push({
          genLine: lineIdx + 1,
          genColumn,
          origLine: origLine + 1,
          origColumn,
        });
      }
    }
  }
  return out;
}

describe("@loom-ui/compiler — deterministic compilerId, staticDeps, dev/prod stripping, and V3 source maps", () => {
  const sampleSource = [
    `import { Show } from "@loom-ui/dom";`,
    `export function ProfileCard(props: {`,
    `  name: { get(): string };`,
    `  draft: any;`,
    `  active: { get(): boolean };`,
    `  onSave: () => void;`,
    `}) {`,
    `  return (`,
    `    <section class="profile">`,
    `      <h2>{\`User: \${props.name.get()}\`}</h2>`,
    `      <input bindValue={props.draft} />`,
    `      <Show when={props.active.get()}>`,
    `        <button onClick={props.onSave}>Save</button>`,
    `      </Show>`,
    `    </section>`,
    `  );`,
    `}`,
  ].join("\n");

  it("emits bit-for-bit identical compilerIds, bindings, templates, and code across repeated compiles", () => {
    const r1 = compileLoom(sampleSource, {
      filename: "E:\\workspace\\ui\\src\\components\\ProfileCard.tsx",
      rootDir: "E:\\workspace\\ui",
      dev: true,
    });
    const r2 = compileLoom(sampleSource, {
      filename: "E:\\workspace\\ui\\src\\components\\ProfileCard.tsx",
      rootDir: "E:\\workspace\\ui",
      dev: true,
    });

    expect(r1.diagnostics).toEqual([]);
    expect(r1.code).toBe(r2.code);
    expect(r1.bindings).toEqual(r2.bindings);
    expect(r1.templates).toEqual(r2.templates);

    // Verify canonical POSIX compilerId format: c:<posixRelPath>:<enclosingSymbol>:<kind>:<ordinal>
    for (const b of r1.bindings) {
      expect(b.compilerId).toMatch(
        /^c:src\/components\/ProfileCard\.tsx:ProfileCard:[a-zA-Z]+:\d+$/
      );
    }
    for (const tpl of r1.templates) {
      expect(tpl.compilerId).toMatch(
        /^c:src\/components\/ProfileCard\.tsx:ProfileCard:tmpl:\d+$/
      );
    }
  });

  it("extracts accurate staticDeps on reactive expressions and two-way bindings", () => {
    const res = compileLoom(sampleSource, {
      filename: "src/ProfileCard.tsx",
      dev: true,
    });
    const textBinding = res.bindings.find((b) => b.kind === "text");
    expect(textBinding?.staticDeps).toEqual(["props.name"]);

    const bindVal = res.bindings.find((b) => b.kind === "bindValue");
    expect(bindVal?.staticDeps).toEqual(["props.draft"]);

    const showBinding = res.bindings.find((b) => b.kind === "show");
    expect(showBinding?.staticDeps).toEqual(["props.active"]);
  });

  it("emits DevBindingMeta ONLY in dev: true and ZERO DevBindingMeta in dev: false (prod)", () => {
    const devRes = compileLoom(sampleSource, {
      filename: "src/ProfileCard.tsx",
      dev: true,
    });
    const prodRes = compileLoom(sampleSource, {
      filename: "src/ProfileCard.tsx",
      dev: false,
    });

    expect(devRes.code).toContain("compilerId:");
    expect(devRes.code).toContain("staticDeps:");
    expect(devRes.code).toContain("location:");
    expect(devRes.code).toContain("c:src/ProfileCard.tsx:ProfileCard:");

    // Prod output must contain ZERO DevBindingMeta artifacts!
    expect(prodRes.code).not.toContain("compilerId");
    expect(prodRes.code).not.toContain("staticDeps");
    expect(prodRes.code).not.toContain("location");
    expect(prodRes.code).not.toContain("c:src/ProfileCard.tsx");

    // Static bindings & templates records are still populated for offline tooling
    expect(prodRes.bindings.length).toBe(devRes.bindings.length);
    expect(prodRes.templates.length).toBe(devRes.templates.length);
  });

  it("generates accurate V3 source maps mapping generated bindings back to original TSX lines", () => {
    const res = compileLoom(sampleSource, {
      filename: "src/ProfileCard.tsx",
      dev: false,
      sourceMaps: true,
    });

    expect(res.map).not.toBeNull();
    expect(res.map!.version).toBe(3);
    expect(res.map!.sources).toContain("src/ProfileCard.tsx");
    expect(res.map!.sourcesContent?.[0]).toBe(sampleSource);
    expect(res.map!.mappings.length).toBeGreaterThan(0);

    const decoded = decodeMappings(res.map!.mappings);
    const genLines = res.code.split("\n");

    // Find generated line containing `props.name.get()` (original line 10)
    const nameGenLine = genLines.findIndex((l) => l.includes("props.name.get()")) + 1;
    expect(nameGenLine).toBeGreaterThan(0);
    const nameMappings = decoded.filter((m) => m.genLine === nameGenLine);
    expect(nameMappings.some((m) => m.origLine === 10)).toBe(true);

    // Find generated line containing `bindValue` (original line 11)
    const bindGenLine = genLines.findIndex((l) => l.includes("_$bindValue(")) + 1;
    expect(bindGenLine).toBeGreaterThan(0);
    const bindMappings = decoded.filter((m) => m.genLine === bindGenLine);
    expect(bindMappings.some((m) => m.origLine === 11)).toBe(true);

    // Find generated line containing `addEvent` (original line 13)
    const eventGenLine = genLines.findIndex((l) => l.includes("_$addEvent(")) + 1;
    expect(eventGenLine).toBeGreaterThan(0);
    const eventMappings = decoded.filter((m) => m.genLine === eventGenLine);
    expect(eventMappings.some((m) => m.origLine === 13)).toBe(true);

    // sourceMaps: false returns null
    const noMap = compileLoom(sampleSource, {
      filename: "src/ProfileCard.tsx",
      sourceMaps: false,
    });
    expect(noMap.map).toBeNull();
  });
});
