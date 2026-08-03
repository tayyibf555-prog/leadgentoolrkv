import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function Home() {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <CardTitle className="text-xl">Lead Gen Co-Pilot</CardTitle>
          <CardDescription>Setup in progress</CardDescription>
        </CardHeader>
      </Card>
    </main>
  );
}
