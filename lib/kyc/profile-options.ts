// lib/kyc/profile-options.ts  (client + server safe)
// One list of allowed answers, shared by Onboarding-style forms and the /api/verify/profile route.
export const PURPOSES = ["personal", "business"] as const;

export const BUSINESS_TYPES = [
  "Freelancer",
  "Agency",
  "Consultant",
  "Ecommerce",
  "Restaurant",
  "Retail",
  "Professional Services",
  "Nonprofit",
  "Other",
] as const;

export const TEAM_SIZES = ["Just Me", "2–10", "11–50", "50+"] as const;

export const HEARD_FROM = [
  "Instagram",
  "Google Search",
  "YouTube",
  "Facebook",
  "LinkedIn",
  "TikTok",
  "WhatsApp",
  "A Friend Told Me",
  "I Read a Blog Post",
  "Other",
] as const;

export const ATTRACTIONS = [
  "Business Bank Account",
  "Easy Bookkeeping & Accounting",
  "Invoices & Receipts",
  "Multi-Signatory Business Accounts",
  "Tax Calculator",
] as const;
