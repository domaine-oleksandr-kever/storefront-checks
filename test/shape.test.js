const test = require("node:test");
const assert = require("node:assert/strict");
const { normaliseSecret, signatureShape, signatureStatus, signatureLabel, signatureInputExpiry, shapeLines, signatureStopReason, signatureSecrets, redact } = require("../dist/crawler");

// Fake values only, shaped like real ones.
const EXP = 1893456000; // 2030-01-01
const INPUT = `sig1=("@authority" "signature-agent");keyid="FAKEKEYQ1=";tag="web-bot-auth";created=1764000000;expires=${EXP}`;
const SIG = "sig1=:RkFLRVNJR05BVFVSRQ==:";
const FRAGMENTS = ["FAKEKEYQ1", "RkFLRVNJR05BVFVSRQ", "web-bot-auth", "@authority"];
const cfg = { inputEnv: "IN", signatureEnv: "SG" };
const now = Date.parse("2026-12-06T12:00:00Z");

const cases = [
  { name: "correct", raw: INPUT, value: INPUT, expiry: true, flags: {} },
  { name: "trailing newline", raw: `${INPUT}\n`, value: INPUT, expiry: true, flags: { hadLeadingOrTrailingWhitespace: true } },
  { name: "wrapped in double quotes", raw: `"${INPUT}"`, value: INPUT, expiry: true, flags: { hadSurroundingQuotes: true } },
  { name: "wrapped in single quotes", raw: `'${INPUT}'`, value: INPUT, expiry: true, flags: { hadSurroundingQuotes: true } },
  { name: "header prefix", raw: `Signature-Input: ${INPUT}`, value: INPUT, expiry: true, flags: { hadHeaderPrefix: true } },
  { name: "prefix inside quotes", raw: `"signature-input:${INPUT}"`, value: INPUT, expiry: true, flags: { hadHeaderPrefix: true, hadSurroundingQuotes: true } },
  { name: "trailing stray quote", raw: `${INPUT}"`, value: `${INPUT}"`, expiry: true, flags: { looksLikeSignatureInput: true } },
  { name: "multi-line", raw: `${INPUT}\nSignature: ${SIG}`, value: `${INPUT}\nSignature: ${SIG}`, expiry: true, flags: { lineCount: 2 } },
  { name: "truncated", raw: INPUT.slice(0, 60), value: INPUT.slice(0, 60), expiry: false, flags: { hasExpires: false, hasCreated: false } },
];

test("normalisation: a table of stored shapes", () => {
  for (const c of cases) {
    const { value, shape } = normaliseSecret(c.raw);
    assert.equal(value, c.value, c.name);
    assert.equal(signatureInputExpiry(c.raw) !== null, c.expiry, `${c.name} expiry`);
    for (const [k, v] of Object.entries(c.flags)) assert.equal(shape[k], v, `${c.name} ${k}`);
    if (!c.flags.hadSurroundingQuotes) assert.equal(shape.hadSurroundingQuotes, false, `${c.name} quotes untouched`);
  }
  assert.equal(signatureInputExpiry(`"${INPUT}"`), EXP * 1000);
  // A correct Signature keeps its colons, and its label is not mistaken for a header name.
  assert.deepEqual([normaliseSecret(SIG).value, normaliseSecret(`Signature: ${SIG}`).value, normaliseSecret(`"${SIG}"`).value], [SIG, SIG, SIG]);
  assert.equal(normaliseSecret("signature=:QUJD:").value, "signature=:QUJD:");
  assert.equal(normaliseSecret(SIG).shape.looksLikeSignature, true);
  // Quotes around something that is not a value are left alone.
  assert.equal(normaliseSecret('"hello"').value, '"hello"');
});

test("status per shape: swapped and multi-line stop the run, unknown expiry gives a hint", () => {
  const st = (IN, SG) => signatureStatus(cfg, { IN, SG }, now);
  assert.equal(st(INPUT, SIG).state, "in use");
  assert.equal(st(`Signature-Input: "${INPUT}"\n`, `"${SIG}"`).state, "in use");
  const swapped = st(SIG, INPUT);
  assert.equal(swapped.state, "values swapped");
  assert.equal(swapped.shape.possiblySwapped, true);
  assert.equal(st(`${INPUT}\nSignature: ${SIG}`, SIG).state, "several lines");
  const truncated = st(INPUT.slice(0, 60), SIG);
  assert.equal(truncated.state, "expiry unknown");
  assert.match(signatureLabel(truncated), /no expires parameter — check that the whole value was pasted/);
  assert.match(signatureLabel(st(SIG, SIG)), /shaped like a Signature/);
  assert.equal(st("Signature-Input:", SIG).state, "secret missing");
  assert.equal(signatureStatus(cfg, { IN: INPUT, SG: SIG }, now, "switched off").state, "switched off");
  assert.equal(signatureLabel(signatureStatus({ ...cfg, transport: "browser" }, { IN: INPUT, SG: SIG }, now)), "in use, expires on 2030-01-01 (UTC), signed by the browser, experimental");
});

test("no fragment of a test value appears in shape facts, labels, hints or stop reasons", () => {
  const outputs = [];
  for (const c of cases) for (const [IN, SG] of [[c.raw, SIG], [SIG, c.raw]]) {
    const s = signatureStatus(cfg, { IN, SG }, now);
    outputs.push(JSON.stringify(s), signatureLabel(s), shapeLines(signatureShape(cfg, { IN, SG }), cfg).join("\n"));
    if (["values swapped", "several lines", "secret missing", "expired"].includes(s.state)) outputs.push(signatureStopReason(s));
  }
  const all = outputs.join("\n");
  for (const f of FRAGMENTS) assert.ok(!all.includes(f), `output holds ${f}`);
  assert.ok(!all.includes(String(EXP)) && !all.includes("1764000000"));
  // Redaction covers the stored and the sent form.
  const env = { IN: `"${INPUT}"\n`, SG: SIG };
  const text = redact(`${env.IN} ${INPUT} ${SIG}`, signatureSecrets(cfg, env));
  for (const f of FRAGMENTS) assert.ok(!text.includes(f));
});

test("swapped values: no date is read from either variable; only the config's expires is used", () => {
  const swapped = signatureStatus(cfg, { IN: SIG, SG: INPUT }, now);
  assert.equal(swapped.state, "values swapped");
  assert.equal(swapped.expires, null);
  assert.equal(swapped.created, null);
  assert.equal(swapped.source, null);
  const withConfig = signatureStatus({ ...cfg, expires: "2027-03-01" }, { IN: SIG, SG: INPUT }, now);
  assert.equal(withConfig.expires, "2027-03-01");
  assert.equal(withConfig.source, "config");
});
