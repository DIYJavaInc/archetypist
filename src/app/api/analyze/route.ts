import { NextRequest, NextResponse } from 'next/server'
import Anthropic from '@anthropic-ai/sdk'
import { getServiceClient } from '@/lib/supabase'
import {
  geocodeLocation,
  getNatalChart,
  calculateSynastryAspects,
  formatChartForPrompt,
  formatAspectsForPrompt,
} from '@/lib/astrology'
import { DAILY_READING_LIMIT, getPayment, isActive, releaseReading, reserveReading, type Payment } from '@/lib/payment'
import { computeArchetypeScores, buildArchetypeContext } from '@/lib/archetype-scoring'

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY!
})

function generateSessionId(): string {
  return `sess_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

async function getSavedAnalysis(sessionId: string) {
  try {
    const { data, error } = await getServiceClient()
      .from('analyses')
      .select('*')
      .eq('session_id', sessionId)
      .maybeSingle()
    if (error) console.error('DB read error (non-fatal):', error)
    return data
  } catch (err) {
    console.error('DB read error (non-fatal):', err)
    return null
  }
}

export async function POST(request: NextRequest) {
  let reservedSubscriptionId: string | null = null

  try {
    const body = await request.json()
    const { tier = 'free', paymentSessionId, newReading } = body
    let { person1, person2, existingSessionId } = body

    // Full readings are only for completed payments
    let payment: Payment | null = null
    if (tier !== 'free') {
      payment = await getPayment(paymentSessionId)
      if (!payment) {
        return NextResponse.json({ error: 'Payment not confirmed' }, { status: 402 })
      }
    }

    if (payment && newReading) {
      // A subscriber asking for another reading
      if (!isActive(payment.subscription)) {
        return NextResponse.json({ error: 'Subscription not active' }, { status: 403 })
      }
      existingSessionId = undefined
    } else if (payment) {
      // The reading this payment was made for
      const paidSessionId = payment.analysisSessionId
      if (!paidSessionId) {
        return NextResponse.json({ error: 'Payment not confirmed' }, { status: 402 })
      }
      existingSessionId = paidSessionId

      const saved = await getSavedAnalysis(paidSessionId)
      if (saved?.full_analysis) {
        // Already delivered (e.g. page refresh): return the same reading
        const { archetype, archetypeDescription, insights, ...fullAnalysis } = saved.full_analysis
        return NextResponse.json({
          sessionId: paidSessionId,
          archetype,
          archetypeDescription,
          insights,
          compatibilityScore: saved.free_analysis?.compatibilityScore,
          scoring: saved.free_analysis?.scoring,
          fullAnalysis,
          subscriber: isActive(payment.subscription),
        })
      }
      // Use the birth data the payment was made for; fall back to what the browser sent
      person1 = saved?.person1_data ?? person1
      person2 = saved?.person2_data ?? person2
    }

    console.log('[analyze] received person1:', JSON.stringify(person1))
    console.log('[analyze] received person2:', JSON.stringify(person2))

    if (!person1?.name || !person1?.date || !person1?.location) {
      return NextResponse.json({ error: 'Missing Person 1 data' }, { status: 400 })
    }
    if (!person2?.name || !person2?.date || !person2?.location) {
      return NextResponse.json({ error: 'Missing Person 2 data' }, { status: 400 })
    }

    if (payment && isActive(payment.subscription)) {
      if (!(await reserveReading(payment.subscription))) {
        return NextResponse.json(
          { error: `You've reached today's limit of ${DAILY_READING_LIMIT} full readings. It resets at midnight UTC.` },
          { status: 429 }
        )
      }
      reservedSubscriptionId = payment.subscription.id
    }

    const sessionId = existingSessionId || generateSessionId()

    // Geocode locations
    const [geo1, geo2] = await Promise.all([
      geocodeLocation(person1.location),
      geocodeLocation(person2.location)
    ])

    // Get natal charts
    const [chart1, chart2] = await Promise.all([
      getNatalChart({
        date: person1.date,
        time: person1.time,
        latitude: geo1.latitude,
        longitude: geo1.longitude,
      }),
      getNatalChart({
        date: person2.date,
        time: person2.time,
        latitude: geo2.latitude,
        longitude: geo2.longitude,
      })
    ])

    // Calculate synastry aspects → deterministic archetype (Claude does not choose)
    const aspects = calculateSynastryAspects(chart1, chart2)
    const scores = computeArchetypeScores(aspects)
    const archetypeContext = buildArchetypeContext(scores)

    // The archetype is fixed by the scoring system before Claude is called
    const archetype = scores.recommendedArchetype

    const compatibilityScore = scores.compatibilityScore

    const scoringOutput = {
      warmth: scores.warmth,
      karma: scores.karma,
      growth: scores.growth,
      totalHarmonious: scores.totalHarmonious,
      totalChallenging: scores.totalChallenging,
      compatibilityScore,
      scoringRule: scores.scoringRule,
      recommendedArchetype: scores.recommendedArchetype,
      finalArchetype: scores.recommendedArchetype, // same: Claude doesn't override
    }

    console.log('[analyze] scoring:', JSON.stringify(scoringOutput))
    console.log('[analyze] deterministic archetype:', archetype)

    const chartSummary1 = formatChartForPrompt('You', chart1)
    const chartSummary2 = formatChartForPrompt(person2.name, chart2)
    const aspectsSummary = formatAspectsForPrompt(aspects, 'You', person2.name)

    if (tier === 'free') {
      const freePrompt = `You are an expert astrologer writing a synastry interpretation. Base your analysis STRICTLY on the data below — no assumptions.

CHART POSITIONS (sign, degree in sign, ecliptic longitude):
${chartSummary1}

${chartSummary2}

CONFIRMED DEGREE-BASED ASPECTS (within standard orbs only):
${aspectsSummary}

CRITICAL RULES — MUST FOLLOW:
1. ONLY reference aspects that appear in the CONFIRMED ASPECTS list above.
2. Do NOT infer aspects from signs alone. Two planets in the same sign are NOT conjunct unless they appear in the list with a confirmed orb.
3. When citing an aspect, always include the sign, degree, and orb (e.g., "Your Moon in Pisces 12.4° conjuncts their Sun in Pisces 18.7° — 6.3° orb").
4. If no aspects are listed for a planet pair, do not mention an aspect between them.

${archetypeContext}

Provide a JSON response with exactly this structure:
{
  "archetypeDescription": "One clear sentence explaining why ${archetype} fits (max 25 words, plain language, cite a specific aspect)",
  "insights": [
    "Cite a specific confirmed aspect with exact degrees and orb and explain what it means for ${archetype}",
    "Cite a second confirmed aspect with exact degrees and orb and explain its significance",
    "Describe a third confirmed aspect or chart pattern and its relevance"
  ]
}`

      const message = await anthropic.messages.create({
        model: 'claude-opus-4-5',
        max_tokens: 600,
        messages: [{ role: 'user', content: freePrompt }]
      })

      const content = message.content[0].type === 'text' ? message.content[0].text : ''
      const jsonMatch = content.match(/\{[\s\S]*\}/)
      if (!jsonMatch) throw new Error('Invalid AI response')

      const parsed = JSON.parse(jsonMatch[0])

      console.log('[analyze] top-level archetype returned:', archetype)
      console.log('[analyze] scoring.finalArchetype:', scoringOutput.finalArchetype)

      // Store in Supabase
      try {
        const supabase = getServiceClient()
        await supabase.from('analyses').upsert({
          session_id: sessionId,
          person1_name: person1.name,
          person2_name: person2.name,
          person1_data: { ...person1, latitude: geo1.latitude, longitude: geo1.longitude },
          person2_data: { ...person2, latitude: geo2.latitude, longitude: geo2.longitude },
          free_analysis: { archetype, ...parsed, compatibilityScore, scoring: scoringOutput },
          payment_status: 'pending',
          tier: 'free',
          created_at: new Date().toISOString()
        }, { onConflict: 'session_id' })
      } catch (dbError) {
        console.error('DB error (non-fatal):', dbError)
      }

      return NextResponse.json({
        sessionId,
        archetype,                        // deterministic — from scoring, not Claude
        archetypeDescription: parsed.archetypeDescription,
        insights: parsed.insights,
        compatibilityScore,
        scoring: scoringOutput,           // full scoring breakdown
      })

    } else {
      const premiumPrompt = `You are a master astrologer providing a comprehensive synastry reading. Base your entire analysis STRICTLY on the data below — no assumptions.

CHART POSITIONS (sign, degree in sign, ecliptic longitude):
${chartSummary1}

${chartSummary2}

CONFIRMED DEGREE-BASED ASPECTS (within standard orbs only):
${aspectsSummary}

CRITICAL RULES — MUST FOLLOW:
1. ONLY reference aspects that appear in the CONFIRMED ASPECTS list above.
2. Do NOT infer aspects from signs alone. Two planets in the same sign are NOT conjunct unless confirmed with a tight orb.
3. When citing any aspect, include sign, degree, and orb (e.g., "Your Venus in Capricorn 22.1° trines their Jupiter in Virgo 20.4° — 1.7° orb").
4. If a planetary area (e.g., Mars) has no confirmed aspect, note that instead of inventing one.
5. Score fields (0–100) should reflect actual aspect quality: tight harmonious aspects = high score, no aspect = 50, challenging aspects = lower.

${archetypeContext}

Provide a detailed JSON response with this EXACT structure (all fields required):
{
  "archetypeDescription": "One clear sentence explaining why ${archetype} fits (max 25 words)",
  "insights": [
    "Cite confirmed aspect 1 with exact degrees and orb",
    "Cite confirmed aspect 2 with exact degrees and orb",
    "Cite confirmed aspect 3 or describe chart patterns"
  ],
  "overview": "3-4 sentence overview grounded in the confirmed aspects above, written for the ${archetype} archetype",
  "sunCompatibility": {
    "aspect": "Confirmed Sun aspect (or 'no major Sun aspect detected')",
    "description": "2-3 sentences citing confirmed data",
    "score": 75
  },
  "moonCompatibility": {
    "aspect": "Confirmed Moon aspect (or 'no major Moon aspect detected')",
    "description": "2-3 sentences citing confirmed data",
    "score": 82
  },
  "venusCompatibility": {
    "aspect": "Confirmed Venus aspect (or 'no major Venus aspect detected')",
    "description": "2-3 sentences citing confirmed data",
    "score": 88
  },
  "marsCompatibility": {
    "aspect": "Confirmed Mars aspect (or 'no major Mars aspect detected')",
    "description": "2-3 sentences citing confirmed data",
    "score": 71
  },
  "communicationStyle": "2-3 sentences on Mercury aspects from the confirmed list",
  "emotionalDynamics": "2-3 sentences on Moon aspects from the confirmed list",
  "romanticPotential": "2-3 sentences on Venus/Mars aspects from the confirmed list",
  "growthOpportunities": ["opportunity 1", "opportunity 2", "opportunity 3"],
  "challenges": ["challenge 1", "challenge 2", "challenge 3"],
  "coreStrengths": ["strength 1", "strength 2", "strength 3", "strength 4"],
  "longTermPotential": "2-3 sentences grounded in chart data",
  "practicalAdvice": ["advice 1", "advice 2", "advice 3"]
}`

      const message = await anthropic.messages.create({
        model: 'claude-opus-4-5',
        max_tokens: 4000,
        messages: [{ role: 'user', content: premiumPrompt }]
      })

      const content = message.content[0].type === 'text' ? message.content[0].text : ''
      const jsonMatch = content.match(/\{[\s\S]*\}/)
      if (!jsonMatch) throw new Error('Invalid AI response')

      const parsed = JSON.parse(jsonMatch[0])

      console.log('[analyze] premium top-level archetype returned:', archetype)
      console.log('[analyze] scoring.finalArchetype:', scoringOutput.finalArchetype)

      // Update Supabase record
      try {
        const supabase = getServiceClient()
        const { error: saveError } = await supabase.from('analyses').upsert({
          session_id: sessionId,
          person1_name: person1.name,
          person2_name: person2.name,
          person1_data: { ...person1, latitude: geo1.latitude, longitude: geo1.longitude },
          person2_data: { ...person2, latitude: geo2.latitude, longitude: geo2.longitude },
          free_analysis: {
            archetype,
            archetypeDescription: parsed.archetypeDescription,
            insights: parsed.insights,
            compatibilityScore,
            scoring: scoringOutput,
          },
          full_analysis: { archetype, ...parsed },
          payment_status: 'completed',
          tier: 'premium',
          updated_at: new Date().toISOString()
        }, { onConflict: 'session_id' })
        if (saveError) console.error('Premium save error (non-fatal):', saveError)
      } catch (dbError) {
        console.error('DB error (non-fatal):', dbError)
      }

      return NextResponse.json({
        sessionId,
        archetype,                        // deterministic — from scoring, not Claude
        archetypeDescription: parsed.archetypeDescription,
        insights: parsed.insights,
        compatibilityScore,
        scoring: scoringOutput,
        fullAnalysis: {
          overview: parsed.overview,
          sunCompatibility: parsed.sunCompatibility,
          moonCompatibility: parsed.moonCompatibility,
          venusCompatibility: parsed.venusCompatibility,
          marsCompatibility: parsed.marsCompatibility,
          communicationStyle: parsed.communicationStyle,
          emotionalDynamics: parsed.emotionalDynamics,
          romanticPotential: parsed.romanticPotential,
          growthOpportunities: parsed.growthOpportunities,
          challenges: parsed.challenges,
          coreStrengths: parsed.coreStrengths,
          longTermPotential: parsed.longTermPotential,
          practicalAdvice: parsed.practicalAdvice
        },
        subscriber: reservedSubscriptionId !== null,
      })
    }
  } catch (error) {
    console.error('Analyze error:', error)
    if (reservedSubscriptionId) {
      await releaseReading(reservedSubscriptionId).catch((err) => console.error('Release reading error:', err))
    }
    return NextResponse.json(
      { error: 'Analysis failed. Please try again.' },
      { status: 500 }
    )
  }
}
