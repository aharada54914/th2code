export const task = "Check the local approval flow";
export const question = "Allow this offline operation?";
export const answer = "Offline operation approved";

export const registry = {
  codex: {
    async models() {
      return ["codex-local"];
    },
    async run(job, context) {
      if (job.role !== "lead" || job.target.modelId !== "codex-local" || !job.task.includes(task))
        throw Error("Unexpected job");
      const choice = await context.ask("local", question, ["Allow once", "Deny"]);
      if (choice !== "Allow once") throw Error("Approval denied");
      return answer;
    },
  },
};
