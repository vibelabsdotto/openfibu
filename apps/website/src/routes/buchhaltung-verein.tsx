import { LegalFormPage } from "@/components/landing/legal-form-page";
import { createFileRoute } from "@tanstack/react-router";
import { verein } from "@/lib/legal-forms";

export const Route = createFileRoute("/buchhaltung-verein")({ component: () => <LegalFormPage form={verein} /> });
