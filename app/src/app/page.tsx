import Script from 'next/script'

export default function Home() {
  return (
    <>
      <link rel="stylesheet" href="/static/style.css" />
      <div id="app" />
      <Script src="/static/app.js" strategy="afterInteractive" />
    </>
  )
}
