"use client";

import { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useVerificationModal } from "@/app/context/verificationModalContext";
import { useUserContextData } from "@/app/context/userData";

interface ProtectedLinkProps {
  href: string;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  icon?: any;
}

export const ProtectedLink = ({ 
  href, 
  children, 
  className = "", 
  onClick,
  icon: Icon 
}: ProtectedLinkProps) => {
  const router = useRouter();
  const { userData } = useUserContextData();
  const { openVerificationModal } = useVerificationModal();

  // Server-computed in /api/user/me. Legacy bvnVerification is not enough.
  const isVerified = userData?.kycVerified === true;

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    
    if (onClick) {
      onClick();
    }

    if (!isVerified) {
      openVerificationModal(href);
    } else {
      router.push(href);
    }
  };

  return (
    <Link
      href={isVerified ? href : "#"}
      onClick={handleClick}
      className={className}
      aria-disabled={!isVerified}
    >
      {Icon && <Icon className="w-5 h-5" />}
      {children}
    </Link>
  );
};

interface ProtectedButtonProps {
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  icon?: any;
  redirectTo?: string;
}

export const ProtectedButton = ({
  onClick,
  children,
  className = "",
  icon: Icon,
  redirectTo,
}: ProtectedButtonProps) => {
  const { userData } = useUserContextData();
  const { openVerificationModal } = useVerificationModal();

  const isVerified = userData?.kycVerified === true;

  const handleClick = () => {
    if (!isVerified) {
      openVerificationModal(redirectTo);
    } else if (onClick) {
      onClick();
    }
  };

  return (
    <button onClick={handleClick} className={className} aria-disabled={!isVerified}>
      {Icon && <Icon className="w-5 h-5" />}
      {children}
    </button>
  );
};
