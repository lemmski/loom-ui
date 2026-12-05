import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export type FrameworkId = "loom" | "solid-loom" | "solid" | "react";

export interface AssetSize {
  readonly file: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}

export interface FrameworkBundleMetrics {
  readonly framework: FrameworkId;
  readonly jsBytes: number;
  readonly jsGzipBytes: number;
  readonly cssBytes: number;
  readonly cssGzipBytes: number;
  readonly totalBytes: number;
  readonly totalGzipBytes: number;
  readonly assets: readonly AssetSize[];
}

export interface BuildVerificationReport {
  readonly reactCompilerVerified: boolean;
  readonly reactCompilerEvidence: {
    readonly hasMemoCacheSentinel: boolean;
    readonly cacheSlotMatches: number;
    readonly bundleFile: string;
  };
  readonly loomProdStrippedVerified: boolean;
  readonly loomProdEvidence: {
    readonly forbiddenTokensFound: readonly string[];
    readonly bundleFile: string;
  };
  readonly solidLoomProdStrippedVerified: boolean;
  readonly solidLoomProdEvidence: {
    readonly forbiddenTokensFound: readonly string[];
    readonly bundleFile: string;
  };
  readonly solidProdVerified: boolean;
  readonly solidBundleFile: string;
}

function measureFile(filePath: string, relName: string): AssetSize {
  const buf = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(buf, { level: 9 });
  return {
    file: relName,
    rawBytes: buf.length,
    gzipBytes: gz.length,
  };
}

export function inspectBundlesAndVerifyBuilds(distRoot: string): {
  bundles: Record<FrameworkId, FrameworkBundleMetrics>;
  verification: BuildVerificationReport;
} {
  const frameworks: FrameworkId[] = ["loom", "solid-loom", "solid", "react"];
  const bundles = {} as Record<FrameworkId, FrameworkBundleMetrics>;
  const jsContents = {} as Record<FrameworkId, { file: string; code: string }>;

  for (const fw of frameworks) {
    const fwDir = path.join(distRoot, fw);
    const assetsDir = path.join(fwDir, "assets");
    if (!fs.existsSync(assetsDir)) {
      throw new Error(
        `Missing production build output at ${assetsDir}. Run 'npm --workspace=@loom-ui/benchmarks run build' first.`
      );
    }

    const entries = fs.readdirSync(assetsDir).sort();
    const assets: AssetSize[] = [];
    let jsBytes = 0;
    let jsGzipBytes = 0;
    let cssBytes = 0;
    let cssGzipBytes = 0;
    const jsParts: string[] = [];
    let primaryJsFile = "";

    for (const entry of entries) {
      const fullPath = path.join(assetsDir, entry);
      if (!fs.statSync(fullPath).isFile()) continue;
      if (entry.endsWith(".js")) {
        const size = measureFile(fullPath, entry);
        assets.push(size);
        jsBytes += size.rawBytes;
        jsGzipBytes += size.gzipBytes;
        jsParts.push(fs.readFileSync(fullPath, "utf8"));
        if (!primaryJsFile) primaryJsFile = entry;
      } else if (entry.endsWith(".css")) {
        const size = measureFile(fullPath, entry);
        assets.push(size);
        cssBytes += size.rawBytes;
        cssGzipBytes += size.gzipBytes;
      }
    }

    if (!primaryJsFile) {
      throw new Error(`No JS bundle found in ${assetsDir}`);
    }

    jsContents[fw] = { file: primaryJsFile, code: jsParts.join("\n") };
    bundles[fw] = {
      framework: fw,
      jsBytes,
      jsGzipBytes,
      cssBytes,
      cssGzipBytes,
      totalBytes: jsBytes + cssBytes,
      totalGzipBytes: jsGzipBytes + cssGzipBytes,
      assets,
    };
  }

  // 1. Verify React Compiler 1.0 ACTUALLY optimized the React benchmark bundle
  const reactCode = jsContents.react.code;
  const hasMemoCacheSentinel = reactCode.includes("react.memo_cache_sentinel");
  // React Compiler emits memo cache slot checks/assignments like `e[52]===...` / `e[53]=...`
  const cacheSlotMatches = (reactCode.match(/\b[a-zA-Z_$]\w*\[\d+\]\s*=/g) ?? []).length;
  const reactCompilerVerified = hasMemoCacheSentinel && cacheSlotMatches >= 10;

  if (!reactCompilerVerified) {
    throw new Error(
      `React Compiler build verification FAILED: hasMemoCacheSentinel=${hasMemoCacheSentinel}, cacheSlotMatches=${cacheSlotMatches}. React Compiler must actively optimize benchmarks/apps/react!`
    );
  }

  // 2. Verify Loom production bundle stripped ALL dev instrumentation & inspector references
  const loomCode = jsContents.loom.code;
  const forbiddenLoomTokens = [
    "__LOOM_INSPECT__",
    "@loom-ui/inspect",
    "compilerId:",
    "staticDeps",
    "onDomUpdate",
    "c:apps/",
    "c:src/",
  ];
  const forbiddenTokensFound = forbiddenLoomTokens.filter((tok) =>
    loomCode.includes(tok)
  );
  const loomProdStrippedVerified = forbiddenTokensFound.length === 0;

  if (!loomProdStrippedVerified) {
    throw new Error(
      `Loom production stripping verification FAILED: found forbidden dev tokens [${forbiddenTokensFound.join(", ")}] in ${jsContents.loom.file}`
    );
  }

  // 3. Verify solid-loom production bundle exists and stripped ALL dev guards, hooks & inspector references
  const solidLoomCode = jsContents["solid-loom"].code;
  if (solidLoomCode.length <= 500) {
    throw new Error(
      `SolidJS + @loom-ui/solid production bundle verification FAILED: bundle unexpectedly small.`
    );
  }
  const forbiddenSolidLoomTokens = [
    "@loom-ui/inspect",
    "__LOOM_INSPECT__",
    "installSolidNativeHooks",
    "LOOM_RUNTIME_WRITE_IN_COMPUTED",
    "LOOM_RUNTIME_WRITE_IN_EFFECT",
    "compilerId:",
    "c:apps/",
    "c:src/",
  ];
  const solidLoomForbiddenFound = forbiddenSolidLoomTokens.filter((tok) =>
    solidLoomCode.includes(tok)
  );
  const solidLoomProdStrippedVerified = solidLoomForbiddenFound.length === 0;

  if (!solidLoomProdStrippedVerified) {
    throw new Error(
      `SolidJS + @loom-ui/solid production stripping verification FAILED: found forbidden dev tokens [${solidLoomForbiddenFound.join(", ")}] in ${jsContents["solid-loom"].file}`
    );
  }

  // 4. Verify bare SolidJS production bundle exists and is non-empty
  const solidProdVerified = jsContents.solid.code.length > 500;
  if (!solidProdVerified) {
    throw new Error(`SolidJS production bundle verification FAILED: bundle unexpectedly small.`);
  }

  return {
    bundles,
    verification: {
      reactCompilerVerified,
      reactCompilerEvidence: {
        hasMemoCacheSentinel,
        cacheSlotMatches,
        bundleFile: jsContents.react.file,
      },
      loomProdStrippedVerified,
      loomProdEvidence: {
        forbiddenTokensFound,
        bundleFile: jsContents.loom.file,
      },
      solidLoomProdStrippedVerified,
      solidLoomProdEvidence: {
        forbiddenTokensFound: solidLoomForbiddenFound,
        bundleFile: jsContents["solid-loom"].file,
      },
      solidProdVerified,
      solidBundleFile: jsContents.solid.file,
    },
  };
}
