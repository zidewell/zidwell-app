"use client";
import { generatePageMetadata, generateBreadcrumbSchema } from "@/lib/seo";

const metadata = generatePageMetadata({
  title: "Smart Contract Solutions | Zidwell",
  description: "Create and manage smart contracts effortlessly with Zidwell's secure and automated contract management system.",
  pathname: "/smart-contract",
  keywords: ["smart contract", "blockchain", "contract management", "automated contracts", "Zidwell"],
});


import Features from "@/app/features/contract/_components/Features";
import Pricing from "@/app/features/contract/_components/Pricing";
import SmartContractHero from "@/app/features/contract/_components/SmartContractHero";
import SmartContractStep from "@/app/features/contract/_components/SmartContractStep";
import { useSubscription } from "@/app/hooks/useSubscripion";
import { ArrowLeft } from "lucide-react"; 
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/components/ui/button";
import Footer from "@/app/components/home-component/Footer";
import { Nav } from "@/app/components/home-component/Nav";

const ContractLandingPage = () => {
  const router = useRouter();

  return (
    <div className="min-h-screen bg-(--bg-secondary) dark:bg-[#0e0e0e] fade-in relative">
      <Nav />
      <div className="max-w-6xl mx-auto px-4 pt-24 md:pt-28">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.back()}
          className="text-(--color-accent-yellow) hover:bg-(--bg-secondary) text-sm md:text-base squircle-md"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          <span className="hidden md:block">Back</span>
        </Button>
      </div>

      <div className="max-w-6xl mx-auto px-4 py-5 ">
        <SmartContractHero />
        <Features />
        <SmartContractStep />
        <Pricing />
      </div>
    </div>
  );
};

export default ContractLandingPage;