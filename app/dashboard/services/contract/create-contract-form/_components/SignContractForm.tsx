// app/components/sign-contract-form-component/SignContractForm.tsx
import FormBody from "@/app/dashboard/services/contract/create-contract-form/_components/FormBody";
import HowItWorks from "@/app/dashboard/services/contract/create-contract-form/_components/HowItWorks";

const SignContractForm: React.FC = () => {
  return (
    <div className="rounded-lg shadow-sm border border-(--border-color) overflow-hidden">
      <HowItWorks />
      <FormBody />
    </div>
  );
};

export default SignContractForm;
