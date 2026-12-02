import { BenchDesk } from "@/components/bench-desk";

export const metadata = {
  title: "Brih bench — Graph Sharding vs single model",
  description:
    "The same payment intents through Brih's script/Jev/agent path, with cost, latency, and short-circuit rate.",
};

export default function BenchPage() {
  return <BenchDesk />;
}
