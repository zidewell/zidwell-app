// CableBills.tsx
"use client";

import { useEffect, useState } from "react";
import {
  Zap,
  Check,
  AlertCircle,
  Building2Icon,
  ArrowLeft,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/app/components/ui/card";
import { Input } from "@/app/components/ui/input";
import { Label } from "@/app/components/ui/label";
import Image from "next/image";
import { useUserContextData } from "@/app/context/userData";
import CableCustomerCard from "@/app/dashboard/services/buy-cable-tv/_components/CablesCusInfo";
import BouquePlanSelector from "@/app/dashboard/services/buy-cable-tv/_components/BouquetPlanSelector";
import Swal from "sweetalert2";
import Loader from "@/app/components/Loader";
import { Button } from "@/app/components/ui/button";
import { useRouter } from "next/navigation";
import PinPopOver from "@/app/components/PinPopOver";

interface Plan {
  code: string;
  description: string;
  price: string;
}

export default function CableBills() {
  const inputCount = 4;
  const [selectedProvider, setSelectedProvider] = useState<any | null>(null);
  const [userInfo, setUserInfo] = useState<any | null>(null);
  const [decorderNumber, setdecorderNumber] = useState("");
  const [pin, setPin] = useState(Array(inputCount).fill(""));
  const [isOpen, setIsOpen] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<Plan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<any | null>(null);
  const [errors, setErrors] = useState<{ [key: string]: string }>({});
  const [isVerified, setIsVerified] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loading2, setLoading2] = useState(false);
  const [loading3, setLoading3] = useState(false);
  const router = useRouter();
  const { setUserData, userData } = useUserContextData();

  const cableTvProviders = [
    {
      id: "dstv",
      name: "DSTV",
      src: "/cable-img/dstv.png",
    },
    {
      id: "gotv",
      name: "GOTV",
      src: "/cable-img/gotv.png",
    },
    {
      id: "startimes",
      name: "Startimes",
      src: "/cable-img/startimes.png",
    },
    {
      id: "showmax",
      name: "Showmax",
      src: "/cable-img/showmax.png",
    },
  ];

  const validateAmount = (amt: string) => {
    const numAmount = parseFloat(amt);
    if (!amt) return "Amount is required";
    if (numAmount < 100) return "Minimum amount is ₦100";
    if (numAmount > 50000) return "Maximum amount is ₦50,000";
    return "";
  };

  const handledecorderNumberChange = (value: string) => {
    const cleanValue = value.replace(/\D/g, "");
    setdecorderNumber(cleanValue);
    setIsVerified(false);

    if (errors.decorderNumber) {
      setErrors((prev) => ({ ...prev, decorderNumber: "" }));
    }
  };

  const validateForm = () => {
    const newErrors: { [key: string]: string } = {};

    if (!selectedProvider) {
      newErrors.provider = "Please select a Cable provider";
    }

    if (!decorderNumber) {
      newErrors.decorderNumber = "Please verify your decoder number first";
    }

    if (!selectedPlan) {
      newErrors.plan = "Please select a plan";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handlePayment = async (pinCode: string) => {
    if (!validateForm()) return;

    if (!selectedProvider?.id) {
      throw new Error("Please ensure you've selected a provider");
    }

    if (!userInfo) {
      throw new Error("Please validate your decoder number before proceeding");
    }

    if (!selectedPlan) {
      throw new Error("Please select a plan");
    }

    const payload = {
      userId: userData?.id,
      pin: pinCode,
      customerId: decorderNumber,
      cableTvPaymentType: selectedProvider.id,
      amount: Number(selectedPlan?.price || selectedPlan?.amount),
      payerName: userData?.fullName,
      merchantTxRef: `Cable-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    };

    try {
      setLoading3(true);

      const response = await fetch("/api/buy-cable-tv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Transaction failed");
      }

      if (data.zidCoinBalance !== undefined) {
        setUserData((prev: any) => {
          const updated = { ...prev, zidcoinBalance: data.zidCoinBalance };
          localStorage.setItem("userData", JSON.stringify(updated));
          return updated;
        });
      }

      setIsOpen(false);

      setPin(Array(inputCount).fill(""));
      setSelectedProvider(null);
      setSelectedPlan(null);
      setUserInfo(null);
      setdecorderNumber("");

      Swal.fire({
        icon: "success",
        title: "Cable Purchase Successful",
        confirmButtonColor: "var(--color-accent-yellow)",
      });

      return { success: true };
    } catch (error: any) {
      console.error("Purchase error:", error);
      throw error;
    } finally {
      setLoading3(false);
    }
  };

  const validatedecorderNumber = async () => {
    if (!decorderNumber || !selectedProvider) return;

    const params = new URLSearchParams({
      cableTvType: selectedProvider?.id || "",
      customerId: decorderNumber.trim(),
    });

    try {
      setLoading(true);

      const response = await fetch(`/api/validate-cable-tv?${params}`, {
        method: "GET",
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || "Failed to validate decoder number");
      }

      setUserInfo(data);
      setIsVerified(true);
    } catch (error: any) {
      console.error("❌ decoder validation failed:", error.message);
      setIsVerified(false);
      setErrors((prev) => ({
        ...prev,
        decorderNumber: "Invalid decoder number",
      }));
    } finally {
      setLoading(false);
    }
  };

  const getBouquetBundle = async () => {
    if (!selectedProvider?.id) return;

    try {
      setLoading2(true);
      const response = await fetch(
        `/api/cable-tv-bouquet?service=${selectedProvider?.id}`,
      );
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Failed to fetch bundles");
      setBundles(data.data);
    } catch (error: any) {
      console.error("Fetch error:", error.message);
    } finally {
      setLoading2(false);
    }
  };

  useEffect(() => {
    if (selectedProvider) getBouquetBundle();
  }, [selectedProvider]);

  useEffect(() => {
    if (!decorderNumber) return;

    if (!/^[0-9]{10,14}$/.test(decorderNumber)) {
      setErrors((prev) => ({
        ...prev,
        decorderNumber: "Decoder number must be 10–14 digits",
      }));
      return;
    }

    setErrors((prev) => ({ ...prev, decorderNumber: "" }));

    const timeoutId = setTimeout(() => {
      validatedecorderNumber();
    }, 500);

    return () => clearTimeout(timeoutId);
  }, [decorderNumber, selectedProvider]);

  return (
    <div className="space-y-6 md:max-w-5xl md:mx-auto">
      <PinPopOver
  setIsOpen={setIsOpen}
  isOpen={isOpen}
  pin={pin}
  setPin={setPin}
  inputCount={inputCount}
  userId={userData?.id ?? ""}
  onPinReset={() => {
    setPin(Array(inputCount).fill(""));
    setPinError(null);
    setIsOpen(false);
    Swal.fire({
      icon: "success",
      title: "PIN reset",
      text: "Your new transaction PIN is ready. Please try the purchase again.",
      confirmButtonColor: "var(--color-accent-yellow)",
    });
  }}
  onConfirm={async (pinCode) => {
    try {
      setPinError(null);
      await handlePayment(pinCode);
    } catch (error: any) {
      setPinError(
        error.message || "Transaction failed. Please try again.",
      );
      throw error;
    }
  }}
  error={pinError}
  onClearError={() => setPinError(null)}
/>

      <div className="flex items-start space-x-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.back()}
          className="text-(--color-accent-yellow) hover:text-(--color-accent-yellow)/80 hover:bg-(--bg-secondary) text-sm md:text-base"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          <span className="hidden md:block">Back</span>
        </Button>

        <div className="">
          <h1 className="md:text-3xl text-xl font-bold mb-2 text-(--text-primary)">
            Pay Cable Bills
          </h1>
          <p className="text-(--text-secondary)">
            Pay your Cable bills instantly across all Cable/tv providers in
            Nigeria
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <Card className="bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-(--text-primary)">
                <Building2Icon className="w-5 h-5 text-(--color-accent-yellow)" />
                Select Network Provider
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {cableTvProviders?.map((provider: any, index: any) => {
                  const isSelected = selectedProvider?.name === provider.name;

                  return (
                    <div
                      key={index}
                      onClick={() => setSelectedProvider(provider)}
                      className={`relative p-4 border-2 rounded-md transition-all duration-200 cursor-pointer ${
                        isSelected
                          ? "bg-(--color-accent-yellow)/10 border-(--color-accent-yellow) text-(--text-primary) shadow-md"
                          : "bg-(--bg-primary) border-(--border-color) hover:border-(--color-accent-yellow)/50"
                      }`}
                    >
                      <div className="text-center">
                        <div className="w-16 h-16 mx-auto mb-3 relative">
                          <Image
                            src={provider.src}
                            alt={`${provider.name} logo`}
                            fill
                            className="rounded-lg object-contain"
                          />
                        </div>
                        <h3 className="font-semibold text-(--text-primary) text-sm md:text-base">
                          {provider.name}
                        </h3>
                      </div>

                      {isSelected && (
                        <div className="absolute -top-2 -right-2">
                          <div className="w-6 h-6 bg-(--color-accent-yellow) rounded-full flex items-center justify-center">
                            <Check className="w-4 h-4 text-(--color-ink)" />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {errors.provider && (
                <div className="flex items-center gap-2 mt-3 text-red-600">
                  <AlertCircle className="w-4 h-4" />
                  <span className="text-sm">{errors.provider}</span>
                </div>
              )}
            </CardContent>
          </Card>

          {selectedProvider && (
            <Card className="bg-(--bg-primary) border border-(--border-color) shadow-soft squircle-lg">
              <CardHeader>
                <CardTitle className="text-(--text-primary)">
                  Decoder Information
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label
                    htmlFor="decorderNumber"
                    className="text-(--text-primary)"
                  >
                    Decoder Number
                  </Label>
                  <div className="flex items-center gap-3">
                    <Input
                      id="decorderNumber"
                      type="text"
                      placeholder="Enter decoder number"
                      value={decorderNumber}
                      onChange={(e) =>
                        handledecorderNumberChange(e.target.value)
                      }
                      className={`border-(--border-color) bg-(--bg-primary) text-(--text-primary) focus:ring-(--color-accent-yellow) focus:border-(--color-accent-yellow) ${errors.decorderNumber ? "border-destructive" : ""}`}
                      style={{ outline: "none", boxShadow: "none" }}
                      maxLength={13}
                    />
                    {loading ? (
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-(--color-accent-yellow)"></div>
                    ) : isVerified ? (
                      <div
                        className="text-(--color-lemon-green)"
                        title="Verified"
                      >
                        <Check className="w-6 h-6" />
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={validatedecorderNumber}
                        disabled={!decorderNumber}
                        className="border-(--border-color) text-(--text-primary) hover:bg-(--bg-secondary)"
                      >
                        Verify
                      </Button>
                    )}
                  </div>

                  {errors.decorderNumber && (
                    <div className="flex items-center gap-2 mt-1 text-destructive">
                      <AlertCircle className="w-4 h-4" />
                      <span className="text-sm">{errors.decorderNumber}</span>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {isVerified && (
            <div>
              <Label className="text-(--text-primary)">Select Plan</Label>
              <BouquePlanSelector
                plans={bundles}
                selectedPlan={selectedPlan}
                onSelect={(plan) => setSelectedPlan(plan)}
                loading={loading2}
              />
              {errors.plan && (
                <p className="text-sm text-red-500">{errors.plan}</p>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-1">
          <CableCustomerCard
            customerName={userInfo?.data || ""}
            decorderNumber={userInfo?.smartCardNumber || ""}
            service={userInfo?.service || ""}
            selectedProvider={selectedProvider}
            selectedPlan={selectedPlan}
            loading={loading3}
            validateForm={validateForm}
            setIsOpen={setIsOpen}
            errors={errors}
          />
        </div>
      </div>
    </div>
  );
}
