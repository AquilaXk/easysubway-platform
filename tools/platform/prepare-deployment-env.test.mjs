import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = new URL("../..", import.meta.url);
const script = new URL("tools/deploy/prepare-deployment-env.sh", root);
const composeAllowlist = new URL("tools/deploy/compose-server-env.allowlist", root);
const backendAllowlist = new URL("tools/deploy/backend-app-env.allowlist", root);
const ciWorkflow = new URL(".github/workflows/ci.yml", root);

const receiptKey = "EASYSUBWAY_REPORT_RECEIPT_PEPPER";
const legacyReceiptKey = "EASYSUBWAY_REPORT_RECEIPT_TOKEN_PEPPER";
const intentKey = "EASYSUBWAY_REPORT_UPLOAD_INTENT_SIGNING_KEY";
const strongReceipt = "canonical-receipt-pepper-32-bytes-minimum";
const strongIntent = "canonical-upload-intent-key-32-bytes-minimum";
const datapackWorkflowTokenKey = "EASYSUBWAY_DATAPACK_WORKFLOW_TOKEN";
const datapackAutomationStatusTokenKey = "EASYSUBWAY_DATAPACK_AUTOMATION_STATUS_TOKEN";
const datapackCallbackHmacKey = "EASYSUBWAY_DATAPACK_CALLBACK_HMAC_KEY";
const datapackWorkflowToken = "synthetic-datapack-workflow-token";
const datapackAutomationStatusToken = "synthetic-datapack-automation-status-token";
const datapackCallbackHmac = "synthetic-datapack-callback-hmac-key-at-least-32-bytes";
const sharedSecret = "shared-report-secret-value-with-enough-entropy";
const legacySecret = "sensitive-legacy-receipt-pepper-with-enough-entropy";
const journeySearchTimeoutKey = "EASYSUBWAY_JOURNEY_SEARCH_TIMEOUT";
const journeyMaxSearchesPerSessionKey = "EASYSUBWAY_JOURNEY_MAX_SEARCHES_PER_SESSION";
const journeySessionCertificateSha256Key = "EASYSUBWAY_JOURNEY_SESSION_CERTIFICATE_SHA256";
const journeySettings = {
  [journeySearchTimeoutKey]: "PT2S",
  [journeyMaxSearchesPerSessionKey]: "12",
  [journeySessionCertificateSha256Key]: "c".repeat(43),
};

test("required Platform CI owns the canonical report-secret preparation contract", () => {
  const allowlist = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  assert.equal(allowlist.filter((key) => key === receiptKey).length, 1);
  assert.equal(allowlist.filter((key) => key === intentKey).length, 1);
  assert.equal(allowlist.includes(legacyReceiptKey), false);

  const ci = readFileSync(ciWorkflow, "utf8");
  assert.equal(
    ci.split("node --test tools/platform/prepare-deployment-env.test.mjs").length - 1,
    1,
  );
});

test("canonical report and DataPack callback secrets are preserved without the legacy alias", () => {
  const allowlist = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  assert.equal(allowlist.filter((key) => key === datapackWorkflowTokenKey).length, 1);
  assert.equal(allowlist.filter((key) => key === datapackAutomationStatusTokenKey).length, 1);
  assert.equal(allowlist.filter((key) => key === datapackCallbackHmacKey).length, 1);

  const fixture = makeFixture();
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    const backendEnv = readFileSync(join(fixture.outputDirectory, "backend.env"), "utf8");
    assert.match(backendEnv, new RegExp(`^${receiptKey}=${strongReceipt}$`, "m"));
    assert.match(backendEnv, new RegExp(`^${intentKey}=${strongIntent}$`, "m"));
    assert.equal(count(backendEnv, `${datapackWorkflowTokenKey}=${datapackWorkflowToken}`), 1);
    assert.equal(count(backendEnv, `${datapackAutomationStatusTokenKey}=${datapackAutomationStatusToken}`), 1);
    assert.equal(count(backendEnv, `${datapackCallbackHmacKey}=${datapackCallbackHmac}`), 1);
    assert.doesNotMatch(backendEnv, new RegExp(`^${legacyReceiptKey}=`, "m"));
  } finally {
    fixture.cleanup();
  }
});

test("Journey V3 production settings are required and projected exactly once", () => {
  const allowlist = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  for (const key of Object.keys(journeySettings)) {
    assert.equal(allowlist.filter((entry) => entry === key).length, 1);
  }

  const fixture = makeFixture(journeySettings);
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    const backendEnv = readFileSync(join(fixture.outputDirectory, "backend.env"), "utf8");
    for (const [key, value] of Object.entries(journeySettings)) {
      assert.equal(count(backendEnv, `${key}=${value}`), 1);
    }
  } finally {
    fixture.cleanup();
  }
});

test("missing Journey V3 production settings fail before output publication", () => {
  for (const key of Object.keys(journeySettings)) {
    const fixture = makeFixture({ ...journeySettings, [key]: undefined });
    try {
      const result = run(fixture);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, new RegExp(key));
      assert.deepEqual(
        existsSync(fixture.outputDirectory) ? readdirSync(fixture.outputDirectory) : [],
        [],
      );
    } finally {
      fixture.cleanup();
    }
  }
});

test("break-glass credentials and reason are excluded from backend deployment env", () => {
  const breakGlassValues = {
    EASYSUBWAY_ADMIN_BREAK_GLASS_USERNAME: "synthetic-break-glass-username",
    EASYSUBWAY_ADMIN_BREAK_GLASS_PASSWORD: "synthetic-break-glass-password",
    EASYSUBWAY_ADMIN_BREAK_GLASS_REASON: "synthetic-break-glass-reason",
  };
  const bootstrapKey = "EASYSUBWAY_ADMIN_PLATFORM_FLAGS_BREAK_GLASS_BOOTSTRAP";
  const bootstrapValue = "synthetic-break-glass-bootstrap";
  const cases = [
    { EASYSUBWAY_ADMIN_BREAK_GLASS_USERNAME: breakGlassValues.EASYSUBWAY_ADMIN_BREAK_GLASS_USERNAME },
    { EASYSUBWAY_ADMIN_BREAK_GLASS_PASSWORD: breakGlassValues.EASYSUBWAY_ADMIN_BREAK_GLASS_PASSWORD },
    { EASYSUBWAY_ADMIN_BREAK_GLASS_REASON: breakGlassValues.EASYSUBWAY_ADMIN_BREAK_GLASS_REASON },
    breakGlassValues,
  ];

  for (const breakGlassCase of cases) {
    const fixture = makeFixture({ [bootstrapKey]: bootstrapValue, ...breakGlassCase });
    try {
      const result = run(fixture);
      assert.equal(result.status, 0, result.stderr);

      const backendEnv = readFileSync(join(fixture.outputDirectory, "backend.env"), "utf8");
      for (const [key, value] of Object.entries(breakGlassCase)) {
        assert.doesNotMatch(backendEnv, new RegExp(`^${key}=`, "m"));
        assert.equal(backendEnv.includes(value), false);
      }
      assert.match(backendEnv, /^EASYSUBWAY_ADMIN_USERNAME=admin$/m);
      assert.match(backendEnv, /^EASYSUBWAY_ADMIN_PASSWORD=synthetic-admin-password$/m);
      assert.match(backendEnv, new RegExp(`^${bootstrapKey}=${bootstrapValue}$`, "m"));
    } finally {
      fixture.cleanup();
    }
  }

  const allowlist = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  for (const key of Object.keys(breakGlassValues)) {
    assert.equal(allowlist.includes(key), false);
  }
  assert.equal(allowlist.includes(bootstrapKey), true);
});

test("missing weak legacy or equal report secrets fail before output publication", () => {
  const cases = [
    [{ [receiptKey]: undefined }, receiptKey],
    [{ [intentKey]: undefined }, intentKey],
    [{ [receiptKey]: "" }, receiptKey],
    [{ [intentKey]: "" }, intentKey],
    [{ [receiptKey]: "too-short" }, receiptKey],
    [{ [intentKey]: "too-short" }, intentKey],
    [{ [receiptKey]: "local-dev-report-receipt-pepper" }, receiptKey],
    [{ [intentKey]: "local-dev-report-upload-intent-signing-key" }, intentKey],
    [{ [receiptKey]: undefined, [intentKey]: undefined, [legacyReceiptKey]: legacySecret }, legacyReceiptKey],
    [{ [legacyReceiptKey]: legacySecret }, legacyReceiptKey],
    [{ [legacyReceiptKey]: "" }, legacyReceiptKey],
    [{ [receiptKey]: sharedSecret, [intentKey]: `  ${sharedSecret}  ` }, "서로 달라야"],
  ];

  for (const [overrides, expectedIdentity] of cases) {
    const fixture = makeFixture(overrides);
    try {
      const result = run(fixture);
      assert.equal(result.status, 1, JSON.stringify({ overrides: Object.keys(overrides), result }));
      assert.match(result.stderr, new RegExp(expectedIdentity));
      for (const secret of [
        strongReceipt, strongIntent, datapackWorkflowToken, datapackAutomationStatusToken, datapackCallbackHmac, sharedSecret, legacySecret,
      ]) {
        assert.equal(result.stderr.includes(secret), false);
      }
      assert.deepEqual(
        existsSync(fixture.outputDirectory) ? readdirSync(fixture.outputDirectory) : [],
        [],
      );
    } finally {
      fixture.cleanup();
    }
  }
});

test("postgres and object-storage bind configuration enforces 127.0.0.1 and projects into compose.env", () => {
  const allowlist = readFileSync(composeAllowlist, "utf8").split("\n").filter(Boolean);
  assert.equal(allowlist.includes("EASYSUBWAY_POSTGRES_BIND"), true);
  assert.equal(allowlist.includes("EASYSUBWAY_OBJECT_STORAGE_BIND"), true);

  const fixture = makeFixture({
    EASYSUBWAY_POSTGRES_BIND: "127.0.0.1",
    EASYSUBWAY_OBJECT_STORAGE_BIND: "127.0.0.1",
  });
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    const composeEnv = readFileSync(join(fixture.outputDirectory, "compose.env"), "utf8");
    assert.match(composeEnv, /^EASYSUBWAY_POSTGRES_BIND=127\.0\.0\.1$/m);
    assert.match(composeEnv, /^EASYSUBWAY_OBJECT_STORAGE_BIND=127\.0\.0\.1$/m);
  } finally {
    fixture.cleanup();
  }
});

test("non-127.0.0.1 postgres and object-storage binds fail closed before publication", () => {
  for (const [key, invalidVal] of [
    ["EASYSUBWAY_POSTGRES_BIND", "0.0.0.0"],
    ["EASYSUBWAY_POSTGRES_BIND", "192.168.1.100"],
    ["EASYSUBWAY_OBJECT_STORAGE_BIND", "0.0.0.0"],
    ["EASYSUBWAY_OBJECT_STORAGE_BIND", "10.0.0.1"],
  ]) {
    const fixture = makeFixture({ [key]: invalidVal });
    try {
      const result = run(fixture);
      assert.equal(result.status, 1, `Expected failure for ${key}=${invalidVal}`);
      assert.match(result.stderr, /must be 127\.0\.0\.1/);
    } finally {
      fixture.cleanup();
    }
  }
});

test("EASYSUBWAY_SEOUL_METRO_ELEVATOR_SERVICE_KEY is required and projected into backend.env", () => {
  const elevatorKey = "EASYSUBWAY_SEOUL_METRO_ELEVATOR_SERVICE_KEY";
  const elevatorValue = "synthetic-elevator-key";

  const allowlist = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  assert.equal(allowlist.includes(elevatorKey), true);

  for (const missingValue of [undefined, ""]) {
    const fixture = makeFixture({ [elevatorKey]: missingValue });
    try {
      const result = run(fixture);
      assert.equal(result.status, 1, `Expected failure when ${elevatorKey} is missing or empty`);
      assert.match(result.stderr, new RegExp(elevatorKey));
      assert.equal(result.stderr.includes(elevatorValue), false);
      assert.deepEqual(
        existsSync(fixture.outputDirectory) ? readdirSync(fixture.outputDirectory) : [],
        [],
      );
    } finally {
      fixture.cleanup();
    }
  }

  const fixture = makeFixture({ [elevatorKey]: elevatorValue });
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    const backendEnv = readFileSync(join(fixture.outputDirectory, "backend.env"), "utf8");
    assert.match(backendEnv, new RegExp(`^${elevatorKey}=${elevatorValue}$`, "m"));
  } finally {
    fixture.cleanup();
  }
});

test("JVM option injection variables are excluded from allowlists and stripped from rendered env files", () => {
  const forbiddenJvmKeys = [
    "JAVA_TOOL_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "_JAVA_OPTIONS",
    "JAVA_OPTS",
  ];
  const composeKeys = readFileSync(composeAllowlist, "utf8").split("\n").filter(Boolean);
  const backendKeys = readFileSync(backendAllowlist, "utf8").split("\n").filter(Boolean);
  for (const key of forbiddenJvmKeys) {
    assert.equal(composeKeys.includes(key), false, `${key} must not be in compose allowlist`);
    assert.equal(backendKeys.includes(key), false, `${key} must not be in backend allowlist`);
  }

  const fixture = makeFixture({
    JAVA_TOOL_OPTIONS: "-javaagent:/tmp/rogue.jar",
    JDK_JAVA_OPTIONS: "-XX:+UnlockDiagnosticVMOptions",
    _JAVA_OPTIONS: "-Xmx64m",
    JAVA_OPTS: "-Drogue=1",
  });
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr);
    const composeEnv = readFileSync(join(fixture.outputDirectory, "compose.env"), "utf8");
    const backendEnv = readFileSync(join(fixture.outputDirectory, "backend.env"), "utf8");
    for (const key of forbiddenJvmKeys) {
      assert.doesNotMatch(composeEnv, new RegExp(`^${key}=`, "m"));
      assert.doesNotMatch(backendEnv, new RegExp(`^${key}=`, "m"));
    }
  } finally {
    fixture.cleanup();
  }
});

function makeFixture(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), "platform-report-env-"));
  const sourceEnv = join(directory, "source.env");
  const outputDirectory = join(directory, "output");
  const values = new Map([
    ["EASYSUBWAY_ADMIN_USERNAME", "admin"],
    ["EASYSUBWAY_ADMIN_PASSWORD", "synthetic-admin-password"],
    ["EASYSUBWAY_POSTGRES_USER", "easysubway"],
    ["EASYSUBWAY_POSTGRES_PASSWORD", "synthetic-postgres-password"],
    ["EASYSUBWAY_DATASOURCE_URL", "jdbc:postgresql://postgres:5432/easysubway"],
    ["EASYSUBWAY_DATASOURCE_USERNAME", "easysubway"],
    ["EASYSUBWAY_DATASOURCE_PASSWORD", "synthetic-postgres-password"],
    ["EASYSUBWAY_REPORT_UPLOAD_BUCKET", "report-uploads"],
    ["EASYSUBWAY_OBJECT_STORAGE_ACCESS_KEY", "synthetic-access-key"],
    ["EASYSUBWAY_OBJECT_STORAGE_SECRET_KEY", "synthetic-secret-key"],
    ["EASYSUBWAY_ADS_ASSET_ORIGIN", "https://assets.aquilaxk.site"],
    ["EASYSUBWAY_TAGO_TRAIN_SERVICE_KEY", "synthetic-tago-key"],
    ["EASYSUBWAY_SEOUL_METRO_ELEVATOR_SERVICE_KEY", "synthetic-elevator-key"],
    ["EASYSUBWAY_ADS_EVENT_DAILY_CAP", "1"],
    ["EASYSUBWAY_ROUTE_V2_ORIGIN_SECRET", "a".repeat(43)],
    ["EASYSUBWAY_ROUTE_V2_PLAY_INTEGRITY_CERTIFICATE_SHA256", "b".repeat(43)],
    ["EASYSUBWAY_PLAY_INTEGRITY_CREDENTIALS_BASE64", "synthetic-play-integrity"],
    ...Object.entries(journeySettings),
    ["EASYSUBWAY_ROUTE_V2_TRUSTED_PROXY_CIDR", "172.16.0.0/12"],
    ["EASYSUBWAY_ROUTE_V2_SESSION_RATE_PER_MINUTE", "5"],
    ["EASYSUBWAY_ROUTE_V2_SESSION_BURST", "2"],
    ["EASYSUBWAY_ROUTE_V2_SEARCH_RATE_PER_MINUTE", "10"],
    ["EASYSUBWAY_ROUTE_V2_SEARCH_BURST", "3"],
    ["EASYSUBWAY_ROUTE_V2_SESSION_MAX_REQUESTS", "50"],
    ["EASYSUBWAY_BACKEND_BIND", "127.0.0.1"],
    ["EASYSUBWAY_REPORT_OBJECT_STORAGE_INTERNAL_ENDPOINT", "http://object-storage:9000"],
    ["EASYSUBWAY_REPORT_UPLOAD_PUBLIC_BASE_URL", "https://uploads.aquilaxk.site"],
    ["EASYSUBWAY_TRUSTED_PROXY_CIDRS", "172.16.0.0/12"],
    [receiptKey, strongReceipt],
    [intentKey, strongIntent],
    [datapackWorkflowTokenKey, datapackWorkflowToken],
    [datapackAutomationStatusTokenKey, datapackAutomationStatusToken],
    [datapackCallbackHmacKey, datapackCallbackHmac],
  ]);
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) values.delete(key);
    else values.set(key, value);
  }
  writeFileSync(sourceEnv, `${[...values].map(([key, value]) => `${key}=${value}`).join("\n")}\n`);
  return {
    directory,
    sourceEnv,
    outputDirectory,
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

function run(fixture, extraEnv = {}) {
  return spawnSync("bash", [
    script.pathname,
    fixture.sourceEnv,
    composeAllowlist.pathname,
    backendAllowlist.pathname,
    fixture.outputDirectory,
  ], {
    cwd: root,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, ...extraEnv },
  });
}

test("EASYSUBWAY_DEPLOY_TARGET=k3s accepts strict private/loopback CIDRs and rejects wildcards or public ranges", () => {
  const validFixture = makeFixture({
    EASYSUBWAY_TRUSTED_PROXY_CIDRS: "172.16.0.0/12,10.42.0.0/16,10.0.1.25/32,127.0.0.1/32,192.168.10.0/24",
  });
  try {
    const okResult = run(validFixture, { EASYSUBWAY_DEPLOY_TARGET: "k3s" });
    assert.equal(okResult.status, 0, okResult.stderr);
    const backendEnv = readFileSync(join(validFixture.outputDirectory, "backend.env"), "utf8");
    assert.match(backendEnv, /EASYSUBWAY_TRUSTED_PROXY_CIDRS=172\.16\.0\.0\/12,10\.42\.0\.0\/16,10\.0\.1\.25\/32,127\.0\.0\.1\/32,192\.168\.10\.0\/24/);
  } finally {
    validFixture.cleanup();
  }

  for (const badCidrs of [
    "",
    "0.0.0.0/0",
    "172.16.0.0/12,8.8.8.8/32",
    "172.16.0.0/11",
    "10.42.0.1/16",
    "172.16.0.0/12,",
  ]) {
    const badFixture = makeFixture({ EASYSUBWAY_TRUSTED_PROXY_CIDRS: badCidrs });
    try {
      const badResult = run(badFixture, { EASYSUBWAY_DEPLOY_TARGET: "k3s" });
      assert.notEqual(badResult.status, 0, `expected failure for ${badCidrs}`);
    } finally {
      badFixture.cleanup();
    }
  }
});

function count(value, token) {
  return value.split(token).length - 1;
}
