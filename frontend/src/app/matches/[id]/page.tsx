import { MatchList } from "@/components/dashboard";

export const metadata = { title: "Match summary | Krikbuzz Live" };

export default async function MatchSummary({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MatchList matchId={id} />;
}
