import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2024-06-20'
})

// The checkout page header comes from the Stripe account's business_profile.name,
// not from checkout session params. Update it once per cold start (idempotent).
async function ensureAccountName() {
  try {
    await fetch('https://api.stripe.com/v1/account', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        'business_profile[name]': 'Nova Digital',
        'business_profile[url]': 'https://archetypist.vercel.app',
      }).toString(),
    })
  } catch (err) {
    console.warn('[checkout] account name sync failed (non-fatal):', err)
  }
}

export async function POST(request: NextRequest) {
  await ensureAccountName()

  try {
    const { priceId, sessionId } = await request.json()

    if (!priceId || !sessionId) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const isSubscription = priceId === process.env.NEXT_PUBLIC_STRIPE_PRICE_MONTHLY
    // Return customers to the same address they left, where their birth details are saved
    const appUrl = request.headers.get('origin') || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = isSubscription
      ? [
          {
            price_data: {
              currency: 'usd',
              unit_amount: 999,
              recurring: { interval: 'month' },
              product_data: {
                name: 'Archetypist Monthly Subscription',
                description: 'Unlimited synastry analyses and relationship archetype readings (up to 5 readings a day)',
              },
            },
            quantity: 1,
          },
        ]
      : [
          {
            price_data: {
              currency: 'usd',
              unit_amount: 1999,
              product_data: {
                name: 'Archetypist One-Time Report',
                description: 'Complete synastry analysis and relationship archetype reading',
              },
            },
            quantity: 1,
          },
        ]

    const checkoutParams: Stripe.Checkout.SessionCreateParams = {
      payment_method_types: ['card'],
      line_items: lineItems,
      mode: isSubscription ? 'subscription' : 'payment',
      success_url: `${appUrl}/analyzer?payment=success&session_id=${sessionId}&plan=${isSubscription ? 'monthly' : 'onetime'}&stripe_session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/analyzer?payment=cancelled`,
      metadata: { analysisSessionId: sessionId },
      allow_promotion_codes: true,
    }

    const checkoutSession = await stripe.checkout.sessions.create(checkoutParams)

    return NextResponse.json({ url: checkoutSession.url, checkoutSessionId: checkoutSession.id })
  } catch (error) {
    console.error('Checkout error:', error)
    return NextResponse.json(
      { error: 'Failed to create checkout session' },
      { status: 500 }
    )
  }
}
