import { LegalFormPage } from "@/components/landing/legal-form-page";
import { createFileRoute } from "@tanstack/react-router";
import { ugGmbh } from "@/lib/legal-forms";

export const Route = createFileRoute("/jahresabschluss-ug-gmbh")({ component: () => <LegalFormPage form={ugGmbh} /> });
