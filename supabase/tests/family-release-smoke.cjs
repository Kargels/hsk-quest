// Exercise the release against one explicitly selected project with disposable QA identities.
// Admin credentials are used for provisioning and inspection only.
const assert = require('node:assert/strict');
const {createHash, randomBytes, randomUUID} = require('node:crypto');
const {fixtures} = require('./fixtures.cjs');

const url = new URL(process.env.HSK_QA_URL);
const local = url.origin === 'http://127.0.0.1:54321';
if (url.href !== url.origin + '/' ||
    !(local || /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url.origin)) ||
    url.origin !== process.env.HSK_QA_CONFIRMED_TARGET) {
  throw Error('An explicitly confirmed local test or hosted project origin is required.');
}
const publicKey = process.env.HSK_QA_PUBLISHABLE_KEY;
const adminKey = process.env.HSK_QA_ADMIN_KEY;
if (!publicKey?.startsWith('sb_publishable_') || !adminKey || publicKey === adminKey) {
  throw Error('Supply separate project keys through the local environment.');
}
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;

async function request(path, {key = publicKey, token, body} = {}) {
  const response = await fetch(url.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      apikey: key,
      ...(token ? {Authorization: 'Bearer ' + token} : {}),
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return {status: response.status, data: await response.json().catch(() => null), path: path.split('?')[0]};
}

function ok({status, data, path}) {
  assert.ok(status >= 200 && status < 300, `${path}: HTTP ${status}, ${data?.code || data?.error_code || ''}`);
  return data;
}

const legacyAdminJwt = !adminKey.startsWith('sb_secret_');
const admin = (path, body) => request(path, {key: adminKey, token: legacyAdminJwt ? adminKey : undefined, body}).then(ok);
const rpc = (name, token, body) => request('/rest/v1/rpc/' + name, {token, body});

async function testAccount() {
  const email = 'hsk-release-qa-' + randomUUID() + '@example.invalid';
  const password = randomBytes(32).toString('base64url');
  const user = await admin('/auth/v1/admin/users', {email, password, email_confirm: true});
  const session = ok(await request('/auth/v1/token?grant_type=password', {body: {email, password}}));
  assert.equal(session.user.id, user.id);
  return {id: user.id, token: session.access_token};
}

async function main() {
  const [student, parent, outsider] = await Promise.all([testAccount(), testAccount(), testAccount()]);
  const learner = randomUUID();
  await admin('/rest/v1/learners', {id: learner, display_name: 'HSK release QA ' + learner});
  await admin('/rest/v1/learner_access', [
    {learner_id: learner, auth_user_id: student.id, role: 'student'},
    {learner_id: learner, auth_user_id: parent.id, role: 'parent'},
  ]);
  const past = await fixtures(student.id, learner);
  const identity = {learner_id: learner, profile_id: student.id, device_id: past.device};
  const enroll = token => rpc('register_student_device', token, {p_device_id: past.device});
  assert.deepEqual(ok(await enroll(student.token)), identity);
  assert.deepEqual(ok(await enroll(student.token)), identity);
  for (const token of [parent.token, outsider.token, undefined]) {
    assert.ok([401, 403].includes((await enroll(token)).status));
  }

  const latest = new Map();
  for (const op of past.operations) latest.set(op.source + ':' + op.attempt_id, op);
  const baseline = [...latest.values()].map(op => ({...op, base_revision: 0, revision: 1}));
  const manifest = {
    id: randomUUID(),
    learner_id: learner,
    source_device_id: past.device,
    source_schema_version: 1,
    source_hash: sha(baseline.map(op => op.payload.raw)),
    counts: [],
    items: baseline.map(op => ({
      operation_id: op.operation_id, source: op.source, attempt_id: op.attempt_id,
      revision: op.revision, payload_hash: op.payload_hash, canonical_hash: sha(canonical(op.payload)),
      operation_hash: sha(op),
    })),
  };
  for (const op of baseline) {
    const ack = ok(await rpc('accept_import_operation', student.token, {p_manifest: manifest, p_operation: JSON.stringify(op)}));
    assert.equal(ack.operation_id, op.operation_id);
    assert.equal(ack.payload_hash, op.payload_hash);
  }
  const complete = ok(await rpc('finish_migration_import', student.token, {p_manifest: manifest}));
  assert.equal(complete.status, 'completed');
  assert.equal(complete.verified, baseline.length);

  const next = await fixtures(student.id, learner);
  const normal = next.operations.filter(op => op.source === 'legacy_daily').map(op => ({...op, device_id: past.device}));
  const sync = (op, token) => rpc('accept_sync_operation', token, {p_operation: JSON.stringify(op)});
  for (const token of [parent.token, outsider.token]) assert.equal((await sync(normal[0], token)).status, 403);
  for (const op of normal) {
    const ack = ok(await sync(op, student.token));
    assert.equal(ack.operation_id, op.operation_id);
    assert.equal(ack.revision, op.revision);
    assert.deepEqual(ok(await sync(op, student.token)), ack);
  }

  const dashboard = token => rpc('parent_dashboard', token, {p_learner: learner, p_days: 0, p_limit: 50});
  const parentView = ok(await dashboard(parent.token));
  assert.equal(parentView.total, baseline.length + 1);
  for (const token of [student.token, outsider.token]) assert.equal((await dashboard(token)).status, 403);
  const attempts = await admin('/rest/v1/attempts?learner_id=eq.' + learner);
  assert.deepEqual(parentView.rows.map(row => row.id).sort(), attempts.map(row => row.id).sort());
  const last = normal.at(-1);
  const attempt = attempts.find(row => row.native_id === last.attempt_id);
  assert.equal(attempt.status, 'completed');
  const detail = ok(await rpc('parent_attempt_detail', parent.token, {p_learner: learner, p_attempt: attempt.id}));
  assert.equal(detail.responses.length, last.payload.raw.answers.length);
  assert.deepEqual(detail.checkpoint.payload, last.payload);
  for (const answer of last.payload.raw.answers) assert.ok(detail.responses.some(row => sha(canonical(row.payload)) === sha(canonical(answer))));
  const outsiderRows = ok(await request('/rest/v1/attempts?learner_id=eq.' + learner, {token: outsider.token}));
  assert.deepEqual(outsiderRows, []);
  const deniedInsert = await request('/rest/v1/devices', {token: student.token, body: {id: randomUUID(), learner_id: learner, auth_user_id: student.id}});
  assert.equal(deniedInsert.status, 403);
  console.log(JSON.stringify({target: url.origin, testLearner: learner, imported: baseline.length, syncReceipts: normal.length, parentTotal: parentView.total, accessChecks: 'passed'}));
}

main().catch(error => {
  console.error(error.message.split('\n')[0]);
  process.exitCode = 1;
});
