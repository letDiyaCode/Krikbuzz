import { MatchList } from "@/components/dashboard";

export const metadata = { title: "Live matches | Krikbuzz Live" };

export default function Live() {
  return <MatchList liveOnly />;
}
