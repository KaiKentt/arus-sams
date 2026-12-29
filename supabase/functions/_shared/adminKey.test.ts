import test from 'node:test'
import assert from 'node:assert/strict'
import { adminKey } from './adminKey.ts'

const read = (values: Record<string, string>) => adminKey((name) => values[name])

test('uses the new default secret key', () => {
  assert.equal(read({ SUPABASE_SECRET_KEYS: '{"other":"b","default":"a"}', SUPABASE_SERVICE_ROLE_KEY: 'old' }), 'a')
})

test('uses another secret key when none is named default', () => {
  assert.equal(read({ SUPABASE_SECRET_KEYS: '{"arus":"b"}', SUPABASE_SERVICE_ROLE_KEY: 'old' }), 'b')
})

test('falls back to the old key when the new ones are missing, empty or broken', () => {
  for (const value of ['', '{}', 'null', 'not json']) {
    assert.equal(read({ SUPABASE_SECRET_KEYS: value, SUPABASE_SERVICE_ROLE_KEY: 'old' }), 'old')
  }
  assert.equal(read({ SUPABASE_SERVICE_ROLE_KEY: 'old' }), 'old')
})
