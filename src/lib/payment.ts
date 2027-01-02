import Stripe from 'stripe'

/**
 * Checks with Stripe that a checkout session was completed and paid.
 * Returns the analysis session it paid for, or null if it isn't a valid payment.
 * Throws if Stripe can't be reached, so the caller can ask the customer to retry.
 */
export async function getPaidAnalysisSessionId(stripeSessionId: unknown): Promise<string | null> {
  if (typeof stripeSessionId !== 'string' || !stripeSessionId.startsWith('cs_')) return null

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2024-06-20' })
  try {
    const session = await stripe.checkout.sessions.retrieve(stripeSessionId)
    // payment_status is 'no_payment_required' when a promotion code covers the full price
    if (session.status !== 'complete' || session.payment_status === 'unpaid') return null
    return session.metadata?.analysisSessionId ?? null
  } catch (err) {
    if (err instanceof Stripe.errors.StripeInvalidRequestError) return null
    throw err
  }
}
