import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import '../styles/globals.css'
import PixelPageView from '@/components/PixelPageView'

const inter = Inter({ subsets: ['latin'] })

const openaiPixel = `!function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(j,f);}(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");oaiq("init",{pixelId:"Jp8SRHeeSyd3Zo5LsYMNxA",debug:false});`

export const metadata: Metadata = {
  title: 'Archetypist - Relationship Synastry Analyzer',
  description: 'Discover your relationship archetype through the ancient wisdom of synastry astrology. Uncover your cosmic connection with birth chart analysis.',
  keywords: 'synastry, astrology, relationship compatibility, birth chart, zodiac, horoscope',
  openGraph: {
    title: 'Archetypist - Relationship Synastry Analyzer',
    description: 'Discover your cosmic connection with synastry analysis',
    type: 'website',
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: openaiPixel }} />
      </head>
      <body className={`${inter.className} bg-slate-900 text-white min-h-screen`}>
        <PixelPageView />
        {children}
      </body>
    </html>
  )
}
