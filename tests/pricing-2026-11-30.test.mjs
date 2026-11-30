// Pricing after the 2026-12-01 schema change: rows are keyed by framing ×
// resolution tier × quality, so the estimate must fill in what the server
// derives for billing (1:1 default, framing, billed tier, GIF frame count)
// on a copy, without touching the payload it would send.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildPayload } from "../scripts/lib/payload.mjs";
import {
  derivePricingInput,
  estimatePayload,
  pricingUsesFraming,
  selectPolicy,
} from "../scripts/lib/pricing.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const pricing = read("pricing-2026-11-30.json");
const oldPricing = read("pricing-2026-11-06.json");
const cases = read("pricing-cases-2026-11-30.json");
const rows = pricing.rows;
const rowFor = (model) => rows.find((row) => row.model_name === model);
const MODELS = {
  t2i: "gpt-image-2.6-flare/text-to-image",
  i2i: "gpt-image-2.6-flare/image-to-image",
};

const PRICING_BODY = JSON.stringify({ data: rows });
const NO_PROMOTIONS_BODY = JSON.stringify({ data: [] });

/** Reuses one pre-serialized body: 1614 estimates must stay fast. */
async function fakeFetch(url) {
  const text = String(url);
  if (text.includes("/api/pricing")) {
    return new Response(PRICING_BODY, { status: 200, headers: { "content-type": "application/json" } });
  }
  if (text.includes("/api/promotions")) {
    return new Response(NO_PROMOTIONS_BODY, { status: 200, headers: { "content-type": "application/json" } });
  }
  throw new Error(`unexpected URL ${url}`);
}

const NO_PROMOTION_WINDOW = () => 1794000000000;

test("the new pricing rows are keyed by framing; the old ones are not", () => {
  for (const row of rows) assert.equal(pricingUsesFraming(row), true, row.model_name);
  for (const row of oldPricing.rows) assert.equal(pricingUsesFraming(row), false, row.model_name);
});

test("the billed tier and framing follow the backend size tier", () => {
  const square = derivePricingInput({ resolution: "1K" });
  assert.equal(square.input.aspect_ratio, "1:1", "an omitted ratio is billed as the schema default");
  assert.equal(square.input.framing, "square");
  assert.equal(square.input.resolution, "1K");

  const standard = derivePricingInput({ aspect_ratio: "16:9", resolution: "2K" });
  assert.equal(standard.input.framing, "standard");
  assert.equal(standard.input.resolution, "2K");

  // 3:1 at 4K outputs 3840×1280 = 4,915,200 px, which bills as 2K.
  const panorama = derivePricingInput({ aspect_ratio: "3:1", resolution: "4K" });
  assert.equal(panorama.input.framing, "panorama");
  assert.equal(panorama.input.resolution, "2K");

  const pixels = derivePricingInput({ aspect_ratio: "2048x2048", resolution: "4K" });
  assert.equal(pixels.input.framing, "square");
  assert.equal(pixels.input.resolution, "2K", "WxH ignores resolution and bills by total pixels");

  const gif = derivePricingInput({ output_format: "gif", resolution: "4K" });
  assert.equal(gif.input.frame_count, 9, "an omitted GIF frame count bills as the schema default");
  assert.equal(gif.input.aspect_ratio, undefined, "a GIF must not carry aspect_ratio");
});

test("sizes the server refuses get no estimate instead of a guessed price", () => {
  assert.match(derivePricingInput({ aspect_ratio: "auto" }).error, /auto is no longer accepted/);
  assert.match(derivePricingInput({ aspect_ratio: "5:1" }).error, /must not exceed 3:1/);
  assert.match(derivePricingInput({ aspect_ratio: "512x512" }).error, /total pixels/);
  assert.match(derivePricingInput({ aspect_ratio: "4096x1024" }).error, /must not exceed 3840/);
  assert.match(derivePricingInput({ aspect_ratio: "1000x1000" }).error, /multiples of 16/);
  assert.match(derivePricingInput({ output_format: "gif", aspect_ratio: "1:1" }).error, /does not accept aspect_ratio/);
});

test("the derivation never writes into the payload it was given", () => {
  const built = buildPayload({ prompt: "p", aspectRatio: "3:1", resolution: "4K" });
  const before = JSON.stringify(built.payload);
  derivePricingInput(built.payload.input);
  assert.equal(JSON.stringify(built.payload), before, "the sent payload must stay untouched");
  assert.ok(!("framing" in built.payload.input));
});

test("1:1 at 1K low costs $0.019 (square, png)", async () => {
  const built = buildPayload({ prompt: "p", quality: "low" });
  const estimate = await estimatePayload(built.payload, { fetchImpl: fakeFetch, now: NO_PROMOTION_WINDOW });
  assert.equal(estimate.listUsd, 0.019);
  assert.equal(estimate.estimatedUsd, 0.019);
  assert.match(estimate.ruleName, /SQUARE.*LOW.*1K/);
  assert.equal(estimate.priceBasis.framing, "square");
});

test("image-to-image adds the $0.0066 reference-image addon", async () => {
  const built = buildPayload({
    prompt: "edit",
    quality: "low",
    imageSources: ["https://x/a.png", "https://x/b.png"],
  });
  const estimate = await estimatePayload(built.payload, { fetchImpl: fakeFetch, now: NO_PROMOTION_WINDOW });
  assert.equal(estimate.listUsd, 0.019);
  assert.equal(estimate.referenceAddonUsd, 0.0066);
  assert.equal(estimate.referenceAddonTotalUsd, 0.0132);
  assert.equal(estimate.estimatedUsd, 0.0322);
  assert.equal(selectPolicy(rowFor(MODELS.i2i), derivePricingInput(built.payload.input).input).unitUsd, 0.019);
});

test("the old pricing rows are matched exactly as before (no size-tier derivation)", async () => {
  const oldRow = oldPricing.rows.find((row) => row.model_name === MODELS.t2i);
  const inputs = [
    { quality: "low", resolution: "4K", output_format: "png", aspect_ratio: "3:1" },
    { quality: "high", resolution: "2K", output_format: "svg", aspect_ratio: "21:9" },
    { quality: "low", output_format: "gif" },
    { quality: "max" },
  ];
  for (const input of inputs) {
    const payload = { model: MODELS.t2i, input };
    const estimate = await estimatePayload(payload, {
      fetchImpl: async (url) =>
        String(url).includes("/api/pricing")
          ? new Response(JSON.stringify({ data: oldPricing.rows }), { status: 200 })
          : new Response(JSON.stringify({ data: [] }), { status: 200 }),
      now: NO_PROMOTION_WINDOW,
    });
    const expected = selectPolicy(oldRow, input);
    assert.equal(estimate.listUsd, expected.unitUsd, JSON.stringify(input));
    assert.equal(estimate.ruleName, expected.ruleName, JSON.stringify(input));
    assert.equal(estimate.priceBasis.framing, null);
  }
});

test("every captured DEV expectation reproduces exactly", async (t) => {
  const failures = [];
  for (const entry of cases.cases) {
    const payload = { model: MODELS[entry.model], input: structuredClone(entry.input) };
    const estimate = await estimatePayload(payload, { fetchImpl: fakeFetch, now: NO_PROMOTION_WINDOW });
    if (entry.expect == null) {
      // The server refuses these sizes before billing, so there is no price.
      if (!(estimate.estimatedUsd == null && estimate.error)) {
        failures.push({ ...entry, got: estimate.estimatedUsd, rule: estimate.ruleName });
      }
      continue;
    }
    const quota = estimate.estimatedUsd == null ? null : Math.round(estimate.estimatedUsd * 500000);
    if (quota !== entry.expect) {
      failures.push({ ...entry, got: quota, rule: estimate.ruleName, error: estimate.error });
    }
  }
  t.diagnostic(`pricing cases passed ${cases.cases.length - failures.length}/${cases.cases.length}`);
  assert.deepEqual(failures.slice(0, 10), [], `first mismatches out of ${cases.cases.length}`);
  assert.equal(
    failures.length,
    0,
    `passed ${cases.cases.length - failures.length}/${cases.cases.length}; first mismatch: ${JSON.stringify(failures[0])}`,
  );
});