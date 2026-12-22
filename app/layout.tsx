import './globals.css'

export const metadata = {
  title: 'Confía · profesionales de belleza a domicilio',
  description: 'Profesionales verificadas de belleza a domicilio en Santo Domingo y Santiago. Confía te pone en contacto.',
}

export const viewport = { width: 'device-width', initialScale: 1 }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  )
}
