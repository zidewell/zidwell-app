



"use client";

import { useEffect, useMemo } from "react";
import AboutSection from "@/app/accountants/_components/AboutSection";
import ClienteleSection from "@/app/accountants/_components/ClientelSection";
import CTASection from "@/app/accountants/_components/CTASection";
import Footer from "@/app/accountants/_components/Footer";
import HeroSection from "@/app/accountants/_components/HeroSection";
import Navbar from "@/app/accountants/_components/Navbar";
import PricingSection from "@/app/accountants/_components/PricingSection";
import ProcessSection from "@/app/accountants/_components/ProcessSection";
import ServicesSection from "@/app/accountants/_components/ServicesSection";
import TestimonialsSection from "@/app/accountants/_components/TestimonialsSection";
import WhyUsSection from "@/app/accountants/_components/WhyUseSection";
import Aos from "aos";

const animations = [
  "fade-up",
  "fade-down",
  "fade-left",
  "fade-right",
  "zoom-in",
  "zoom-in-up",
  "flip-left",
  "flip-right",
];

const page = () => {
  useEffect(() => {
    Aos.init({
      duration: 800,
      once: true,
    });
  }, []);

  const sectionAnimations = useMemo(() => {
    const sections = [
      { id: "hero", name: "HeroSection" },
      { id: "about", name: "AboutSection" },
      { id: "clientele", name: "ClienteleSection" },
      { id: "services", name: "ServicesSection" },
      { id: "process", name: "ProcessSection" },
      { id: "pricing", name: "PricingSection" },
      { id: "testimonials", name: "TestimonialsSection" },
      { id: "whyus", name: "WhyUsSection" },
      { id: "cta", name: "CTASection" },
    ];
    
    return sections.map(section => ({
      ...section,
      animation: animations[Math.floor(Math.random() * animations.length)],
      delay: Math.floor(Math.random() * 200), // Random delay between 0-200ms
    }));
  }, []);

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main>
        {sectionAnimations.map((section) => (
          <div 
            key={section.id}
            data-aos={section.animation}
            data-aos-delay={section.delay}
          >
            {section.id === "hero" && <HeroSection />}
            {section.id === "about" && <AboutSection />}
            {section.id === "clientele" && <ClienteleSection />}
            {section.id === "services" && <ServicesSection />}
            {section.id === "process" && <ProcessSection />}
            {section.id === "pricing" && <PricingSection />}
            {section.id === "testimonials" && <TestimonialsSection />}
            {section.id === "whyus" && <WhyUsSection />}
            {section.id === "cta" && <CTASection />}
          </div>
        ))}
      </main>
      <Footer />
    </div>
  );
};

export default page;