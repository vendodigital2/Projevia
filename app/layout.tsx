import type { Metadata, Viewport } from "next";
import "./globals.css";
import PwaRegister from "./pwa-register";
export const metadata: Metadata = { title: "Projevia — Des idées à concrétiser", description: "Des concepts d'applications accompagnés de leur cahier des charges et de leur stratégie.", manifest: "/manifest.webmanifest", appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Projevia" } };
export const viewport: Viewport = { themeColor: "#080b0d", width: "device-width", initialScale: 1 };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="fr"><body><PwaRegister />{children}</body></html>; }