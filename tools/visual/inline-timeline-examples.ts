import type { Timeline } from "../../src/features/session/inline-ui-parts.ts";

/**
 * Timeline visual fixtures for the Expo web component harness. Pure data (typed
 * against the decoded contract) so they also decode through `decodeInlineUi`
 * identically to relay payloads. Not imported by the app or mock relay scenarios
 * (scenario-control.test.ts pins mock-relay scenario counts).
 */

/** Motivating history: 16 chronologically ordered milestones, 3 highlighted. */
export const timelineWorkersRights: Timeline = {
	type: "timeline",
	title: "Industrial Revolution to Workers' Rights",
	events: [
		{
			date: "1802",
			label: "Health and Morals of Apprentices Act",
			description:
				"First limited factory law; regulated pauper apprentices' hours on paper without inspectors.",
		},
		{
			date: "1819",
			label: "Cotton Mills Act",
			description:
				"Banned cotton-mill work for children under nine and set a twelve-hour day; rarely enforced.",
		},
		{
			date: "1824–1825",
			label: "Combination Acts repealed",
			description:
				"Repealed bans on worker combinations so trade unions could organise openly.",
		},
		{
			date: "1833",
			label: "Factory Act + inspectors",
			description:
				"Limited child labour hours and appointed the first effective factory inspectors.",
		},
		{
			date: "1834",
			label: "Poor Law Amendment Act",
			description:
				"Workhouse system pushed able-bodied paupers toward low-wage industrial work.",
		},
		{
			date: "1842",
			label: "Mines Act",
			description:
				"Banned underground mine work by women and by children under ten.",
		},
		{
			date: "1847",
			label: "Ten Hours Act",
			description:
				"Limited women and young workers in textile mills to a ten-hour working day.",
		},
		{
			date: "1867",
			label: "Factory Acts Extension Act",
			description:
				"Extended factory inspection beyond textiles to smaller workshops and non-textile trades.",
		},
		{
			date: "1875",
			label: "Conspiracy and Protection of Property Act",
			description:
				"Decriminalised peaceful picketing and protected lawful trade-union activity.",
		},
		{
			date: "1878",
			label: "Factory and Workshop Act",
			description:
				"Consolidated decades of factory legislation into one statute covering workshops.",
		},
		{
			date: "1893",
			label: "Independent Labour Party",
			description:
				"Founded in Bradford to seek independent working-class representation in Parliament.",
		},
		{
			date: "1901",
			label: "Taff Vale judgement",
			description:
				"House of Lords made unions liable for strike damages, galvanising the Labour Party.",
		},
		{
			date: "1906",
			label: "Trades Disputes Act",
			description:
				"Restored union immunity from tort damages and protected peaceful picketing in law.",
		},
		{
			date: "1911",
			label: "National Insurance Act",
			description:
				"Introduced state health insurance and limited unemployment insurance for workers.",
		},
		{
			date: "1918",
			label: "Representation of the People Act",
			description:
				"Gave the vote to nearly all adult men and women over thirty meeting property rules.",
		},
		{
			date: "1998",
			label: "National Minimum Wage Act",
			description:
				"Established a statutory national minimum wage enforced across sectors.",
		},
	],
	highlight: [
		"Factory Act + inspectors",
		"Trades Disputes Act",
		"National Minimum Wage Act",
	],
};

/** Arabic / RTL vertical rail fixture (mixed digits and Latin token). */
export const timelineArabic: Timeline = {
	type: "timeline",
	title: "محطات في تاريخ حقوق العمال",
	events: [
		{
			date: "1802",
			label: "أول قانون للمصانع",
			description:
				"تنظيم ساعات عمل المتدربين في المصانع لأول مرة، مع غياب فعلي للرقابة.",
		},
		{
			date: "١٨٣٣",
			label: "قانون المصانع ومفتشون",
			description:
				"تحديد ساعات عمل الأطفال وتعيين أول مفتشين فعليين لمراقبة تطبيق القانون.",
		},
		{
			date: "1847",
			label: "قانون عشر ساعات",
			description: "حصر يوم العمل في مصانع النسيج في عشر ساعات للنساء والشبان.",
		},
		{
			date: "1919",
			label: "تأسيس منظمة العمل الدولية ILO في فيرساي",
			description:
				"ظهور أول منظمة دولية مخصصة لمعايير العمل، ثم انضمامها إلى الأمم المتحدة عام 1946.",
		},
		{
			date: "1998",
			label: "قانون الحد الأدنى للأجور",
			description: "إقرار حد أدنى قانوني للأجور يُطبق على القطاعات المختلفة.",
		},
	],
	highlight: ["قانون المصانع ومفتشون", "قانون الحد الأدنى للأجور"],
};

/** 3-event case with NO highlight and optional descriptions omitted. */
export const timelinePlain: Timeline = {
	type: "timeline",
	title: "Release milestones without highlights",
	events: [
		{ date: "Phase 1", label: "RFC drafted and reviewed" },
		{
			date: "Phase 2",
			label: "Pilot rollout",
			description:
				"Enabled for internal sessions only; feedback collected weekly.",
		},
		{ date: "Phase 3", label: "General availability" },
	],
};

const unbroken = (seed: string, length: number): string => {
	let out = "";
	let i = 0;
	while (out.length < length) {
		out += `${seed}${(i % 10).toString()}`;
		i++;
	}
	return out.slice(0, length);
};

/** Max-contract stress: 32 events, 64-unit unbroken dates/labels, 256-unit unbroken descriptions. */
export const timelineStress: Timeline = {
	type: "timeline",
	title: "Extreme 32-event stress with unbroken strings and no spaces",
	events: Array.from({ length: 32 }, (_, index) => ({
		date: unbroken(`D${index}X`, 64),
		label: unbroken(`Milestone${index}LabelToken`, 64),
		description: unbroken(`Description${index}LongUnbrokenSegment`, 256),
	})),
	highlight: [0, 5, 11, 18, 24, 31].map((index) =>
		unbroken(`Milestone${index}LabelToken`, 64),
	),
};

/** Default timeline set rendered by `?case=timeline`. */
export const inlineTimelineExamples: readonly Timeline[] = [
	timelineWorkersRights,
	timelinePlain,
];
