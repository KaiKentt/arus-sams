import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CALLBACK_DATA_BYTES,
  buildHeadmasterVerificationKeyboard,
  evaluateCallbackGuard,
  isValidWebhookSecret,
  parseFloodAlertCallbackData,
} from './floodAlertActions.ts'

const SAMPLE_UUID = '550e8400-e29b-41d4-a716-446655440000'
const enc = new TextEncoder()

test('buildHeadmasterVerificationKeyboard produces valid <=64 byte callback_data', () => {
  const markup = buildHeadmasterVerificationKeyboard(SAMPLE_UUID)
  assert.equal(markup.inline_keyboard.length, 1)
  assert.equal(markup.inline_keyboard[0].length, 2)

  const [confirmBtn, dismissBtn] = markup.inline_keyboard[0]
  assert.equal(confirmBtn.text, '✅ Confirm & Broadcast')
  assert.equal(confirmBtn.callback_data, `fa:b:${SAMPLE_UUID}`)
  assert.equal(dismissBtn.text, '❌ Dismiss')
  assert.equal(dismissBtn.callback_data, `fa:d:${SAMPLE_UUID}`)

  assert.ok(enc.encode(confirmBtn.callback_data).length <= MAX_CALLBACK_DATA_BYTES)
  assert.ok(enc.encode(dismissBtn.callback_data).length <= MAX_CALLBACK_DATA_BYTES)
})

test('parseFloodAlertCallbackData accepts valid fa:b/fa:d UUIDs and rejects invalid payloads', () => {
  assert.deepEqual(parseFloodAlertCallbackData(`fa:b:${SAMPLE_UUID}`), {
    action: 'broadcast',
    alertId: SAMPLE_UUID,
  })
  assert.deepEqual(parseFloodAlertCallbackData(`fa:d:${SAMPLE_UUID}`), {
    action: 'dismiss',
    alertId: SAMPLE_UUID,
  })

  for (const bad of [
    null,
    undefined,
    123,
    '',
    'fa:x:' + SAMPLE_UUID,
    'fa:b:not-a-uuid',
    'fa:d:12345',
    `fa:b:${SAMPLE_UUID}-extra-padding-to-exceed-sixty-four-bytes-123456789`,
  ]) {
    assert.equal(parseFloodAlertCallbackData(bad), null)
  }
})

test('isValidWebhookSecret checks secret token in constant time', () => {
  assert.equal(isValidWebhookSecret('my-secret-token', 'my-secret-token'), true)
  assert.equal(isValidWebhookSecret('my-secret-tokeN', 'my-secret-token'), false)
  assert.equal(isValidWebhookSecret('short', 'my-secret-token'), false)
  assert.equal(isValidWebhookSecret('', 'my-secret-token'), false)
  assert.equal(isValidWebhookSecret('my-secret-token', ''), false)
  assert.equal(isValidWebhookSecret(null, 'my-secret-token'), false)
  assert.equal(isValidWebhookSecret('my-secret-token', undefined), false)
})

test('evaluateCallbackGuard enforces authorization, missing alerts, and stale statuses', () => {
  const pending = { school_id: 'school-A', status: 'pending_verification' }
  const broadcast = { school_id: 'school-A', status: 'broadcast' }
  const dismissed = { school_id: 'school-A', status: 'dismissed' }

  const headA = { id: 'hm-1', role: 'headmaster', school_id: 'school-A' }
  const headB = { id: 'hm-2', role: 'headmaster', school_id: 'school-B' }
  const admin = { id: 'sa-1', role: 'superadmin', school_id: null }
  const teacher = { id: 't-1', role: 'standard_teacher', school_id: 'school-A' }

  // Missing alert
  assert.equal(evaluateCallbackGuard(headA, null).ok, false)
  const missing = evaluateCallbackGuard(headA, null)
  assert.equal(!missing.ok && missing.reason, 'not_found')

  // Unauthorized callers
  for (const caller of [null, teacher, { id: 'a-1', role: 'asset_teacher', school_id: 'school-A' }, headB]) {
    const res = evaluateCallbackGuard(caller, pending)
    assert.equal(res.ok, false)
    assert.equal(!res.ok && res.reason, 'unauthorized')
  }

  // Already handled / stale alerts
  for (const stale of [broadcast, dismissed]) {
    const res = evaluateCallbackGuard(headA, stale)
    assert.equal(res.ok, false)
    assert.equal(!res.ok && res.reason, 'already_handled')
    assert.equal(!res.ok && res.toast, 'Already handled')
  }

  // Authorized pending alerts
  assert.deepEqual(evaluateCallbackGuard(headA, pending), { ok: true })
  assert.deepEqual(evaluateCallbackGuard(admin, pending), { ok: true })
})
