import { SportScoreCentre } from "@/components/sportscore-centre";
import "../../[id]/match.css";

export const metadata = { title: "Match centre | Krikbuzz Live" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SportScoreCentre key={id} id={id} />;
}
