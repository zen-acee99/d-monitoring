import { runMockR2SelfTest } from "./mockR2Server.js";
import { E2ETestHarness, RegisteredTest, TestCaseResult } from "./testHarness.js";
import { tier1Tests } from "./tier1.features.js";
import { tier2Tests } from "./tier2.boundaries.js";
import { tier3Tests } from "./tier3.combinations.js";
import { tier4Tests } from "./tier4.scenarios.js";

function printBanner(title: string) {
  console.log(`\n========================================================================`);
  console.log(` ${title}`);
  console.log(`========================================================================`);
}

async function runSuite() {
  const args = process.argv.slice(2);
  const onlySelfTest = args.includes("--self-test") || args.includes("--tier=0");

  printBanner("Cloudflare R2 Storage Integration — 4-Tier Opaque-Box E2E Suite");

  // Tier 0: Ephemeral Local S3 Server Self-Test
  console.log("\n[Tier 0] Ephemeral Local S3 HTTP Server Self-Test...");
  const t0 = await runMockR2SelfTest();
  for (const line of t0.details) {
    console.log(`  ${line}`);
  }
  console.log(`  -> Tier 0 Summary: ${t0.passed}/${t0.total} passed`);

  if (t0.passed !== t0.total) {
    process.exitCode = 1;
    return;
  }

  if (onlySelfTest) {
    process.exitCode = 0;
    return;
  }

  const allTests: RegisteredTest[] = [
    ...tier1Tests,
    ...tier2Tests,
    ...tier3Tests,
    ...tier4Tests,
  ];

  const harness = new E2ETestHarness("dict-monitoring-e2e");
  const results: TestCaseResult[] = [];

  try {
    await harness.start();
    console.log(`\n[Harness] Ephemeral SQLite DB: ${harness.dbFilePath}`);
    console.log(`[Harness] Ephemeral Mock R2 S3: ${harness.mockR2.baseUrl}`);
    console.log(`[Harness] Express API Server:   ${harness.apiBaseUrl}`);

    let currentTier = "";
    for (const tc of allTests) {
      if (tc.tier !== currentTier) {
        currentTier = tc.tier;
        printBanner(`${currentTier}`);
      }

      harness.restoreDefaultEnv();
      const started = Date.now();
      try {
        await tc.fn(harness);
        const durationMs = Date.now() - started;
        results.push({
          id: tc.id,
          tier: tc.tier,
          feature: tc.feature,
          name: tc.name,
          passed: true,
          durationMs,
        });
        console.log(`  PASS [${tc.id}] (${tc.feature}) ${tc.name} (${durationMs}ms)`);
      } catch (err: any) {
        const durationMs = Date.now() - started;
        const message = err?.message || String(err);
        results.push({
          id: tc.id,
          tier: tc.tier,
          feature: tc.feature,
          name: tc.name,
          passed: false,
          durationMs,
          error: message,
        });
        console.log(`  FAIL [${tc.id}] (${tc.feature}) ${tc.name} (${durationMs}ms)`);
        console.log(`       -> ${message}`);
      } finally {
        harness.restoreDefaultEnv();
      }
    }
  } finally {
    await harness.stop();
  }

  // Structured Summary
  printBanner("E2E Suite Summary");
  const tiers = ["Tier 1", "Tier 2", "Tier 3", "Tier 4"] as const;
  for (const tier of tiers) {
    const subset = results.filter((r) => r.tier === tier);
    const passed = subset.filter((r) => r.passed).length;
    console.log(`  ${tier.padEnd(8)} : ${String(passed).padStart(3)} / ${String(subset.length).padStart(3)} passed`);
  }

  const totalPassed = results.filter((r) => r.passed).length;
  const totalFailed = results.length - totalPassed;
  console.log(`  ----------------------------------------`);
  console.log(`  Tier 0   :   ${t0.passed} /   ${t0.total} passed`);
  console.log(`  Tiers 1-4: ${String(totalPassed).padStart(3)} / ${String(results.length).padStart(3)} passed`);
  console.log(`  Failed   : ${totalFailed}`);

  if (totalFailed > 0) {
    console.log(`\nFailed Test IDs:`);
    for (const f of results.filter((r) => !r.passed)) {
      console.log(`  - [${f.id}] ${f.name}: ${f.error}`);
    }
    process.exitCode = 1;
  } else {
    console.log(`\nALL E2E TESTS PASSED!`);
    process.exitCode = 0;
  }
}

runSuite().catch((err) => {
  console.error("Fatal E2E Runner Error:", err);
  process.exitCode = 1;
});
