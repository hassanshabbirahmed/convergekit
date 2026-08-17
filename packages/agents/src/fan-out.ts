import { Annotation, END, Send, START, StateGraph } from '@langchain/langgraph'

/** Parent graph state: the input list and a reducer that concatenates worker results. */
const FanOutState = Annotation.Root({
  items: Annotation<number[]>,
  results: Annotation<number[]>({
    reducer: (left: number[], right: number[]) => left.concat(right),
    default: () => [],
  }),
})

/** Private per-worker input delivered via Send. */
const WorkerInput = Annotation.Root({
  item: Annotation<number>,
})

/** Conditional-edge function: one Send per item → dynamic fan-out. */
function dispatch(state: typeof FanOutState.State) {
  return state.items.map((item) => new Send('worker', { item }))
}

function worker(state: typeof WorkerInput.State) {
  return { results: [state.item * state.item] }
}

export function buildFanOutGraph() {
  return new StateGraph(FanOutState)
    .addNode('dispatch', (_state: typeof FanOutState.State) => ({}))
    .addNode('worker', worker, { input: WorkerInput })
    .addEdge(START, 'dispatch')
    .addConditionalEdges('dispatch', dispatch, ['worker'])
    .addEdge('worker', END)
    .compile()
}
