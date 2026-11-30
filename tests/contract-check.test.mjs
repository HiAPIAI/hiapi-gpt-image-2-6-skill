// Live contract check, run offline against captured public schemas.
//
// Since 2026-12-01 the size field is a `pattern` (15 ratios or WxH) with
// `default: 1:1` and no `auto`; the hidden `framing` field carries the billing
// tier, `frame_count` / `frame_duration_ms` have their `default` keys back, and
// `output_format: gif` forbids `aspect_ratio`. The capture is the DEV public
// API, which already serves the new shape.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkLiveContract, sizeTierProblems } from "../scripts/lib/api.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const captured = read("schemas-2026-11-30.json").schemas;
const pricing = read("pricing-2026-11-30.json");
const promotions = read("promotions-2026-11-06.json");
const sizeTierExtensions = read("size-tier-2026-11-30.json").extensions;

const T2I = ["gpt-image-2.6-flare/text-to-image", "gpt-image-2.6-sunburst/text-to-image"];
const problemsOf = (result) =>
  result.checks.filter((c) => T2I.includes(c.model)).flatMap((c) => c.problems);

function fakeFetch({ schemas = captured, pricingBody = { data: pricing.rows }, promotionsBody = { data: promotions.items } } = {}) {
  return async (url) => {
    const { pathname, searchParams } = new URL(url);
    let body;
    if (pathname === "/api/models/content") {
      const schema = schemas[searchParams.get("name")];
      body = schema ? { data: { input_schema: schema } } : null;
    } else if (pathname === "/api/pricing") body = pricingBody;
    else if (pathname === "/api/promotions") body = promotionsBody;
    return new Response(body ? JSON.stringify(body) : "not found", { status: body ? 200 : 404 });
  };
}

test("the 2026-12-01 public schemas and pricing rows pass the live contract check", async () => {
  const result = await checkLiveContract({ fetchImpl: fakeFetch() });
  assert.deepEqual(
    result.checks.flatMap((c) => c.problems),
    [],
    "schema problems",
  );
  assert.deepEqual(result.pricing.problems, [], "pricing problems");
  assert.deepEqual(result.promotions.problems, [], "promotion problems");
  assert.equal(result.ok, true);
});

test("aspect_ratio with an enum or an auto default is reported", async () => {
  const schemas = structuredClone(captured);
  for (const model of T2I) {
    const ratio = schemas[model].properties.aspect_ratio;
    delete ratio.pattern;
    ratio.enum = ["auto", "1:1"];
    ratio.default = "auto";
  }
  const problems = problemsOf(await checkLiveContract({ fetchImpl: fakeFetch({ schemas }) }));
  assert.equal(problems.filter((p) => p.startsWith("aspect_ratio.enum")).length, 2);
  assert.equal(problems.filter((p) => p.startsWith("aspect_ratio.pattern")).length, 2);
  assert.equal(problems.filter((p) => p.startsWith("aspect_ratio.default")).length, 2);
});

test("a dropped frame default and a GIF rule that accepts auto are reported", async () => {
  const schemas = structuredClone(captured);
  for (const model of T2I) {
    delete schemas[model].properties.frame_count.default;
    const gifRule = schemas[model].allOf.find(
      (rule) => rule.if?.properties?.output_format?.enum?.join() === "gif" && rule.then?.properties?.aspect_ratio,
    );
    if (!gifRule) {
      // Recreate the old rule shape so the check has something to compare.
      schemas[model].allOf.push({
        if: { properties: { output_format: { enum: ["gif"] } }, required: ["output_format", "aspect_ratio"] },
        then: { properties: { aspect_ratio: { enum: ["auto"] } } },
      });
    }
  }
  const problems = problemsOf(await checkLiveContract({ fetchImpl: fakeFetch({ schemas }) }));
  assert.equal(problems.filter((p) => p.startsWith("frame_count.default = undefined")).length, 2);
  assert.equal(problems.filter((p) => p.includes("allOf constraints changed")).length, 2);
});

test("a framing field that stopped being server-computed is reported", async () => {
  const schemas = structuredClone(captured);
  for (const model of T2I) {
    schemas[model].properties.framing.visible = true;
    delete schemas[model].properties.framing["x-hiapi-server-computed"];
  }
  const problems = problemsOf(await checkLiveContract({ fetchImpl: fakeFetch({ schemas }) }));
  assert.equal(problems.filter((p) => p.startsWith("framing.visible")).length, 2);
  assert.equal(problems.filter((p) => p.startsWith("framing.x-hiapi-server-computed")).length, 2);
});

test("the captured x-hiapi-size-tier extension matches the billing constants", () => {
  for (const [model, extension] of Object.entries(sizeTierExtensions)) {
    assert.deepEqual(sizeTierProblems({ "x-hiapi-size-tier": extension }), [], model);
  }
});

test("a changed framing threshold or field in x-hiapi-size-tier is reported", () => {
  const extension = structuredClone(sizeTierExtensions["gpt-image-2.6-flare/text-to-image"]);
  extension.framing_square_max = 1.8;
  extension.resolution_field = "resolution_tier";
  extension.bogus = true;
  const problems = sizeTierProblems({ "x-hiapi-size-tier": extension });
  assert.ok(problems.some((p) => p.includes("framing_square_max = 1.8")));
  assert.ok(problems.some((p) => p.includes("resolution_field")));
  assert.ok(problems.some((p) => p.includes("unknown key bogus")));
});

test("a public schema without x-hiapi-size-tier is not a contract break", () => {
  assert.deepEqual(sizeTierProblems(captured["gpt-image-2.6-flare/text-to-image"]), []);
});