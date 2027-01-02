type PixelEvent =
  | ['page_viewed', 'contents']
  | ['lead_created', 'customer_action']
  | ['checkout_started', 'contents']
  | ['subscription_created', 'plan_enrollment']
  | ['order_created', 'contents']

declare global {
  interface Window {
    oaiq?: (...args: unknown[]) => void
  }
}

// window.oaiq is set up by the OpenAI pixel script in src/app/layout.tsx
export function measure(...[event, type]: PixelEvent) {
  window.oaiq?.('measure', event, { type })
}
