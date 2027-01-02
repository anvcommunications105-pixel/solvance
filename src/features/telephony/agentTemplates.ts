export type AgentLanguage = 'mr-IN' | 'hi-IN' | 'en-IN';

interface Purpose {
  label: string;
  kind: 'collection' | 'sales';
  objective: string;
  instructions: string;
  transferRules: string;
  outcomes: string[];
}

const COLLECTION_OUTCOMES = ['PTP', 'CBK', 'PAID', 'WRONG_NUMBER', 'REFUSED', 'DISPUTE', 'OPT_OUT'];
const COLLECTION_TRANSFER = 'Offer a person when the customer disputes the debt, reports hardship, is upset or asks for a person.';

const PURPOSES = {
  reminder: {
    label: 'Payment reminder',
    kind: 'collection',
    objective: 'Remind the customer politely about their pending payment and find out when they expect to pay.',
    instructions: [
      'After the person has confirmed who they are, say that this is a reminder about their pending payment. Do not name an amount or a due date.',
      'Ask when they expect to be able to pay. If the answer is unclear, ask once for an approximate day.',
      'If they give a day, repeat it once so that both of you have the same day, and thank them.',
      'If money is tight, show understanding and suggest that they talk to the team about it.',
    ].join('\n'),
    transferRules: COLLECTION_TRANSFER,
    outcomes: COLLECTION_OUTCOMES,
  },
  promise: {
    label: 'Promise to pay follow-up',
    kind: 'collection',
    objective: 'Ask a customer who already promised to pay whether the payment is going as planned.',
    instructions: [
      'Only customers who already promised to pay are called with this agent.',
      'After the person has confirmed who they are, say that you are calling about the payment they had planned. Do not name an amount or a date.',
      'Ask whether it is going as planned. If yes, thank them.',
      'If not, ask in a friendly way what day would work now, and repeat that day once.',
    ].join('\n'),
    transferRules: COLLECTION_TRANSFER,
    outcomes: COLLECTION_OUTCOMES,
  },
  feedback: {
    label: 'Customer feedback',
    kind: 'collection',
    objective: 'Ask the customer how their experience with the company was.',
    instructions: [
      'After the person has confirmed who they are, say that you would like to hear about their experience with the company.',
      'Ask how it was. Then ask one short question that fits their answer, for example what could be better.',
      'If they complain, say that you are sorry about it and suggest that they tell the team.',
      'Do not talk about loans, dues or payments.',
    ].join('\n'),
    transferRules: 'Offer a person when the customer has a complaint or asks for a person.',
    outcomes: ['SATISFIED', 'NOT_SATISFIED', 'CBK', 'WRONG_NUMBER', 'OPT_OUT'],
  },
  sales: {
    label: 'Sales and leads',
    kind: 'sales',
    objective: 'Find out whether the company needs our service, and arrange a callback from the sales team if it does.',
    instructions: [
      'Say in one sentence why you are calling. Ask whether the company has a need right now.',
      'If yes, ask one thing at a time: how many they need, what they use now, and when the sales team can call back.',
      'Repeat the callback time once and thank them.',
    ].join('\n'),
    transferRules: 'Offer a callback from the sales team when the customer asks for exact prices or for a person.',
    outcomes: ['HOT_LEAD', 'WARM_LEAD', 'COLD_LEAD', 'CBK', 'WRONG_NUMBER', 'OPT_OUT'],
  },
} satisfies Record<string, Purpose>;

/** What an agent of each language says. `name` is written in the script of the language. */
const SPEECH: Record<AgentLanguage, { greeting: (name: string, company: string, female: boolean) => string; closing: string }> = {
  'mr-IN': {
    greeting: (name, company, female) =>
      `नमस्कार, मी ${name}, ${company} कडून ${female ? 'बोलतेय' : 'बोलतोय'}. मी एक automated assistant आहे. आत्ता दोन मिनिटं बोलू शकतो का?`,
    closing: 'वेळ दिल्याबद्दल धन्यवाद. तुमचा दिवस चांगला जावो.',
  },
  'hi-IN': {
    greeting: (name, company, female) =>
      `नमस्ते, मैं ${name}, ${company} से बोल ${female ? 'रही' : 'रहा'} हूँ. मैं एक automated assistant हूँ. क्या अभी दो मिनट बात हो सकती है?`,
    closing: 'समय देने के लिए धन्यवाद. आपका दिन शुभ हो.',
  },
  'en-IN': {
    greeting: (name, company) => `Hello, this is ${name}, calling from ${company}. I am an automated assistant. Is this a good time to talk?`,
    closing: 'Thank you for your time. Have a good day.',
  },
};

/** What a new agent of each kind starts with. */
export const KIND_DEFAULTS = {
  collection: {
    rules:
      'Say that you are an automated assistant. Confirm the identity of the person before sharing any account detail. Never threaten or mislead. Stop calling anyone who opts out.',
    transferRules: 'Transfer when the customer disputes the debt, reports hardship, is upset or asks for a person.',
    outcomes: COLLECTION_OUTCOMES,
  },
  sales: {
    rules: 'Never invent prices or benefits. Never pressure anyone. Accept a no at once. Stop calling anyone who opts out.',
    transferRules: PURPOSES.sales.transferRules,
    outcomes: PURPOSES.sales.outcomes,
  },
};

interface ReadyAgent {
  name: string;
  spokenName: string;
  language: AgentLanguage;
  voiceGender: 'female' | 'male';
  /** A voice id from `VOICES` in server/src/telephony/aiAgents/sarvam.ts. */
  voice: string;
  purpose: keyof typeof PURPOSES;
}

export const READY_AGENTS: ReadyAgent[] = [
  { name: 'Nilesh', spokenName: 'निलेश', language: 'mr-IN', voiceGender: 'male', voice: 'ratan', purpose: 'reminder' },
  { name: 'Ishita', spokenName: 'इशिता', language: 'mr-IN', voiceGender: 'female', voice: 'ishita', purpose: 'promise' },
  { name: 'Ritu', spokenName: 'रितू', language: 'mr-IN', voiceGender: 'female', voice: 'ritu', purpose: 'feedback' },
  { name: 'Prajakta', spokenName: 'प्राजक्ता', language: 'mr-IN', voiceGender: 'female', voice: 'priya', purpose: 'sales' },
  { name: 'Priya', spokenName: 'प्रिया', language: 'hi-IN', voiceGender: 'female', voice: 'priya', purpose: 'reminder' },
  { name: 'Ashutosh', spokenName: 'आशुतोष', language: 'hi-IN', voiceGender: 'male', voice: 'ashutosh', purpose: 'promise' },
  { name: 'Shubh', spokenName: 'शुभ', language: 'hi-IN', voiceGender: 'male', voice: 'shubh', purpose: 'feedback' },
  { name: 'Sanchita', spokenName: 'Sanchita', language: 'en-IN', voiceGender: 'female', voice: 'ishita', purpose: 'reminder' },
  { name: 'Dev', spokenName: 'Dev', language: 'en-IN', voiceGender: 'male', voice: 'ratan', purpose: 'promise' },
];

export const purposeLabel = (agent: ReadyAgent) => PURPOSES[agent.purpose].label;

/** The agent settings that differ from an empty new agent. */
export function readyAgentConfig(agent: ReadyAgent, company: string) {
  const { kind, objective, instructions, transferRules, outcomes } = PURPOSES[agent.purpose];
  const speech = SPEECH[agent.language];
  return {
    name: agent.name,
    kind,
    ...KIND_DEFAULTS[kind],
    language: agent.language,
    voiceGender: agent.voiceGender,
    voice: agent.voice,
    greeting: speech.greeting(agent.spokenName, company, agent.voiceGender === 'female'),
    closing: speech.closing,
    objective,
    instructions,
    transferRules,
    outcomes: [...outcomes],
  };
}
