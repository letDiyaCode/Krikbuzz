import { redirect } from "next/navigation";
import { MatchCentre } from "@/components/match-centre";
import "./match.css";

export const metadata = { title: "Match centre | Krikbuzz Live" };

export default async function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id === "demo") redirect("/live");
  return <MatchCentre key={id} id={id} />;
}
