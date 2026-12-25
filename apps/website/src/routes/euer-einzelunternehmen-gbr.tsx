import { LegalFormPage } from "@/components/landing/legal-form-page";
import { createFileRoute } from "@tanstack/react-router";
import { selbststaendige } from "@/lib/legal-forms";

export const Route = createFileRoute("/euer-einzelunternehmen-gbr")({ component: () => <LegalFormPage form={selbststaendige} /> });
