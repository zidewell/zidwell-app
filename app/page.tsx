// app/page.tsx
import { Nav } from "./components/home-component/Nav";
import { Hero } from "@/app/_components/Hero";
import { TrustMarquee } from "@/app/_components/TrustMarquee";
import { ToolsBento } from "@/app/_components/ToolsBento";
import { EditorialQuote } from "@/app/_components/EditorialQuote";
import { PricingNew } from "@/app/_components/PricingNew";
import { FAQNew } from "@/app/_components/FAQNew";
import Footer from "./components/home-component/Footer";
import { HowItWorks } from "@/app/_components/HowItWorks";

import { ZidStoreSection } from "@/app/_components/ZidStoreSection";
import { VideoTestimonials } from "@/app/_components/VideoTestimonials";
import { GradientCTA } from "@/app/_components/GradientCTA";
import RecentArticles from "./components/dashboard-component/RecentArticles";

export default function HomePage() {
  return (
    <>
      <Nav />
      {/* pt-16 md:pt-20 offsets the fixed nav (h-16 mobile / md:h-20 desktop) */}
      <main className="pt-16 md:pt-20">
        <Hero />
        <TrustMarquee />

        <ToolsBento />

        <HowItWorks />

        <ZidStoreSection />
        <VideoTestimonials />
        <EditorialQuote />
        <PricingNew />
        <FAQNew />
        <div className="px-6 mx-auto md:w-6xl">
          <RecentArticles />
        </div>
        <GradientCTA />
      </main>
      <Footer />
    </>
  );
}
