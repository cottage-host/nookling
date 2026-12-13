import { Navigate, type RouteObject } from "react-router";
import { ContactsList } from "./ContactsList";
import { ContactDetail } from "./ContactDetail";
import { CompaniesList } from "../companies/CompaniesList";
import { CompanyDetail } from "../companies/CompanyDetail";

// Paths are relative to /admin.
export const contactsAdminRoutes: RouteObject[] = [
  { path: "contacts", element: <ContactsList /> },
  { path: "contacts/:contactId", element: <ContactDetail /> },
  { path: "contacts/companies", element: <CompaniesList /> },
  { path: "contacts/companies/:companyId", element: <CompanyDetail /> },
  { path: "companies/*", element: <Navigate to="/admin/contacts/companies" replace /> },
];
