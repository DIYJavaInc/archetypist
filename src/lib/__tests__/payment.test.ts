import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'

const update = vi.hoisted(() => vi.fn())
const retrieve = vi.hoisted(() => vi.fn())
vi.mock('stripe', () => ({
  default: class {
    subscriptions = { update, retrieve }
  },
}))

import { DAILY_READING_LIMIT, isActive, releaseReading, reserveReading } from '../payment'

const today = new Date().toISOString().slice(0, 10)
const sub = (metadata: Record<string, string>, status = 'active') =>
  ({ id: 'sub_1', status, metadata }) as unknown as Stripe.Subscription

beforeEach(() => vi.clearAllMocks())

describe('daily reading limit', () => {
  it('is 5', () => expect(DAILY_READING_LIMIT).toBe(5))

  it('counts the first reading', async () => {
    expect(await reserveReading(sub({}))).toBe(true)
    expect(update).toHaveBeenCalledWith('sub_1', { metadata: { readings_date: today, readings_count: '1' } })
  })

  it('allows the fifth reading and refuses the sixth', async () => {
    expect(await reserveReading(sub({ readings_date: today, readings_count: '4' }))).toBe(true)
    update.mockClear()
    expect(await reserveReading(sub({ readings_date: today, readings_count: '5' }))).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('starts again on a new day', async () => {
    expect(await reserveReading(sub({ readings_date: '2020-01-01', readings_count: '5' }))).toBe(true)
    expect(update).toHaveBeenCalledWith('sub_1', { metadata: { readings_date: today, readings_count: '1' } })
  })

  it('gives a reading back after a failure', async () => {
    retrieve.mockResolvedValue(sub({ readings_date: today, readings_count: '3' }))
    await releaseReading('sub_1')
    expect(update).toHaveBeenCalledWith('sub_1', { metadata: { readings_count: '2' } })
  })
})

describe('isActive', () => {
  it.each([['active', true], ['trialing', true], ['past_due', false], ['canceled', false], ['unpaid', false]])(
    '%s → %s',
    (status, expected) => expect(isActive(sub({}, status as string))).toBe(expected)
  )
  it('is false without a subscription', () => expect(isActive(null)).toBe(false))
})
