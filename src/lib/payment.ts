import Stripe from 'stripe'

export const DAILY_READING_LIMIT = 5

export interface Payment {
  /** The analysis session this checkout paid for */
  analysisSessionId: string | null
  /** Set when the checkout was for the monthly plan */
  subscription: Stripe.Subscription | null
}

const getStripe = () => new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2024-06-20' })

/**
 * Checks with Stripe that a checkout session was completed and paid.
 * Returns null if it isn't a valid payment.
 * Throws if Stripe can't be reached, so the caller can ask the customer to retry.
 */
export async function getPayment(stripeSessionId: unknown): Promise<Payment | null> {
  if (typeof stripeSessionId !== 'string' || !stripeSessionId.startsWith('cs_')) return null

  try {
    const session = await getStripe().checkout.sessions.retrieve(stripeSessionId, {
      expand: ['subscription'],
    })
    // payment_status is 'no_payment_required' when a promotion code covers the full price
    if (session.status !== 'complete' || session.payment_status === 'unpaid') return null
    return {
      analysisSessionId: session.metadata?.analysisSessionId ?? null,
      subscription: session.subscription as Stripe.Subscription | null,
    }
  } catch (err) {
    if (err instanceof Stripe.errors.StripeInvalidRequestError) return null
    throw err
  }
}

export function isActive(subscription: Stripe.Subscription | null): subscription is Stripe.Subscription {
  return subscription?.status === 'active' || subscription?.status === 'trialing'
}

const today = () => new Date().toISOString().slice(0, 10) // UTC

const readingsToday = (subscription: Stripe.Subscription) =>
  subscription.metadata.readings_date === today() ? Number(subscription.metadata.readings_count) || 0 : 0

/**
 * Counts one reading against the subscription's daily limit. The count is kept in the
 * Stripe subscription's metadata, so it holds across browsers and needs no database table.
 * Returns false when the limit has been reached.
 */
export async function reserveReading(subscription: Stripe.Subscription): Promise<boolean> {
  const used = readingsToday(subscription)
  if (used >= DAILY_READING_LIMIT) return false
  await getStripe().subscriptions.update(subscription.id, {
    metadata: { readings_date: today(), readings_count: String(used + 1) },
  })
  return true
}

/** Gives a reading back when generating it failed. */
export async function releaseReading(subscriptionId: string): Promise<void> {
  const stripe = getStripe()
  const used = readingsToday(await stripe.subscriptions.retrieve(subscriptionId))
  if (used > 0) {
    await stripe.subscriptions.update(subscriptionId, { metadata: { readings_count: String(used - 1) } })
  }
}
