import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth/helpers"
import { PythonPackages } from "@/components/PythonPackages"

export const dynamic = "force-dynamic"

export default async function PythonPage() {
  const user = await getSessionUser()
  if (!user) redirect("/login")
  return <PythonPackages email={user.email} role={user.role === "admin" ? "admin" : "member"} />
}
