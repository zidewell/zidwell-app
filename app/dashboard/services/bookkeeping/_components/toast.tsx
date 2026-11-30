"use client";

import { Toaster as SonnerToaster, toast as sonnerToast } from "sonner";

/** Isolated toaster so bookkeeping feedback isn't duplicated by the app's global toasters. */
export const BOOKKEEPING_TOASTER_ID = "bookkeeping";

export function BookkeepingToaster() {
  return (
    <SonnerToaster
      id={BOOKKEEPING_TOASTER_ID}
      position="top-center"
      richColors
      closeButton
      duration={4000}
      theme="system"
    />
  );
}

export const toast = {
  success: (message: string) =>
    sonnerToast.success(message, { toasterId: BOOKKEEPING_TOASTER_ID }),
  error: (message: string) =>
    sonnerToast.error(message, { toasterId: BOOKKEEPING_TOASTER_ID }),
  info: (message: string) =>
    sonnerToast.info(message, { toasterId: BOOKKEEPING_TOASTER_ID }),
};
