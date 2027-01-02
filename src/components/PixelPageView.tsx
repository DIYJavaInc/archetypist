'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { measure } from '@/lib/pixel'

export default function PixelPageView() {
  const pathname = usePathname()

  useEffect(() => {
    measure('page_viewed', 'contents')
  }, [pathname])

  return null
}
