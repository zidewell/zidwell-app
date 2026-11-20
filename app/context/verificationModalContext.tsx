"use client";

import React, { createContext, useContext, useState, ReactNode, useEffect } from "react";
import { getSafeVerificationRedirect } from "@/lib/kyc/routes";

interface VerificationModalContextType {
  isOpen: boolean;
  redirectTo: string | null;
  openVerificationModal: (redirectTo?: string | null) => void;
  closeVerificationModal: () => void;
}

const VerificationModalContext = createContext<VerificationModalContextType | undefined>(undefined);

export const useVerificationModal = () => {
  const context = useContext(VerificationModalContext);
  if (!context) {
    throw new Error("useVerificationModal must be used within a VerificationModalProvider");
  }
  return context;
};

interface VerificationModalProviderProps {
  children: ReactNode;
}

const REDIRECT_STORAGE_KEY = "verificationRedirect";

export const VerificationModalProvider = ({ children }: VerificationModalProviderProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [redirectTo, setRedirectTo] = useState<string | null>(null);

  // Reset modal state on component mount (handles page refresh)
  useEffect(() => {
    const modalState = sessionStorage.getItem('modalOpen');
    if (modalState === 'true') {
      sessionStorage.removeItem('modalOpen');
      setIsOpen(false);
    }

    const storedRedirect = getSafeVerificationRedirect(
      sessionStorage.getItem(REDIRECT_STORAGE_KEY),
    );
    if (storedRedirect) setRedirectTo(storedRedirect);

    // Cleanup function to ensure modal is closed on unmount
    return () => {
      setIsOpen(false);
      sessionStorage.removeItem('modalOpen');
      sessionStorage.removeItem(REDIRECT_STORAGE_KEY);
    };
  }, []);

  const openVerificationModal = (nextRedirect?: string | null) => {
    const safeRedirect = getSafeVerificationRedirect(nextRedirect);
    setRedirectTo(safeRedirect);
    if (safeRedirect) {
      sessionStorage.setItem(REDIRECT_STORAGE_KEY, safeRedirect);
    } else {
      sessionStorage.removeItem(REDIRECT_STORAGE_KEY);
    }
    setIsOpen(true);
    // Store in sessionStorage to handle refresh if needed
    sessionStorage.setItem('modalOpen', 'true');
  };

  const closeVerificationModal = () => {
    setIsOpen(false);
    setRedirectTo(null);
    sessionStorage.removeItem('modalOpen');
    sessionStorage.removeItem(REDIRECT_STORAGE_KEY);
  };

  return (
    <VerificationModalContext.Provider
      value={{
        isOpen,
        redirectTo,
        openVerificationModal,
        closeVerificationModal,
      }}
    >
      {children}
    </VerificationModalContext.Provider>
  );
};
