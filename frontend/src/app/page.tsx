import { Stadium } from "@/components/stadium";
import { DashboardHero, MatchList } from "@/components/dashboard";

export default function Home() {
  return (
    <>
      <DashboardHero><Stadium /></DashboardHero>
      <MatchList />
    </>
  );
}
