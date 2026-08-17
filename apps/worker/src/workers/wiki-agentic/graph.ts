import { END, MemorySaver, START, StateGraph } from '@langchain/langgraph'
import { decideAfterQa } from './qa.js'
import { fanOut, makeNodes, type GraphDeps } from './nodes.js'
import { SpecialistInput, WikiAgentState, type WikiState } from './state.js'

export function buildWikiGraph(deps: GraphDeps) {
  const n = makeNodes(deps)

  function repair(state: WikiState): Partial<WikiState> {
    return { repairRound: state.repairRound + 1 }
  }

  return new StateGraph(WikiAgentState)
    .addNode('ingest', n.ingest)
    .addNode('planner', n.planner)
    .addNode('router', n.router)
    .addNode('specialist', n.specialist, { input: SpecialistInput })
    .addNode('merge', n.merge)
    .addNode('assemble', n.assemble)
    .addNode('qa', n.qa)
    .addNode('repair', repair)
    .addNode('publish', n.publish)
    .addEdge(START, 'ingest')
    .addEdge('ingest', 'planner')
    .addEdge('planner', 'router')
    .addConditionalEdges('router', (s: WikiState) => fanOut(s), ['specialist'])
    .addEdge('specialist', 'merge')
    .addEdge('merge', 'assemble')
    .addEdge('assemble', 'qa')
    .addConditionalEdges(
      'qa',
      (s: WikiState) => decideAfterQa(s.qaIssues, s.repairRound, deps.repairCap, deps.budget.exceeded),
      { repair: 'repair', publish: 'publish' },
    )
    .addConditionalEdges('repair', (s: WikiState) => fanOut(s, s.repairSlugs), ['specialist'])
    .addEdge('publish', END)
    // MVP checkpointer (spec §88): in-memory, enables `.getState()` inspection during a run.
    // A Postgres checkpointer for cross-process resume is a documented follow-up.
    .compile({ checkpointer: new MemorySaver() })
}
