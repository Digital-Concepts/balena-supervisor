import type { TargetApps } from '../types';
import log from '../lib/supervisor-console';

// Containers can disappear without a target change (e.g. engine watchdog kill),
// and the supervisor only applies on target changes, so nothing recreates them.

export const CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const MIN_TRIGGER_GAP_MS = 30 * 60 * 1000;

export interface ContainerRef {
	appUuid?: string;
	serviceName: string;
}

export function findMissingServices(
	target: TargetApps,
	containers: ContainerRef[],
): string[] {
	const missing: string[] = [];
	for (const [appUuid, app] of Object.entries(target)) {
		if (app.is_host) {
			continue;
		}
		const [release] = Object.values(app.releases ?? {});
		if (release == null) {
			continue;
		}
		const present = new Set(
			containers.filter((c) => c.appUuid === appUuid).map((c) => c.serviceName),
		);
		for (const serviceName of Object.keys(release.services ?? {})) {
			if (!present.has(serviceName)) {
				missing.push(serviceName);
			}
		}
	}
	return missing;
}

export interface ReconcileDeps {
	getTarget: () => Promise<TargetApps>;
	getContainers: () => Promise<ContainerRef[]>;
	isApplying: () => boolean;
	triggerApply: () => void;
	now?: () => number;
}

export function createReconciler(deps: ReconcileDeps) {
	const now = deps.now ?? Date.now;
	let lastTrigger = -Infinity;

	return async function check(): Promise<string[]> {
		if (deps.isApplying()) {
			return [];
		}
		const missing = findMissingServices(
			await deps.getTarget(),
			await deps.getContainers(),
		);
		if (missing.length === 0) {
			return [];
		}
		if (now() - lastTrigger < MIN_TRIGGER_GAP_MS) {
			log.warn(
				`DC reconcile: services still missing ${JSON.stringify(missing)}, waiting for rate limit`,
			);
			return missing;
		}
		lastTrigger = now();
		log.warn(
			`DC reconcile: missing services ${JSON.stringify(missing)}, triggering apply`,
		);
		deps.triggerApply();
		return missing;
	};
}

export function startReconcile(deps: ReconcileDeps): NodeJS.Timeout {
	const check = createReconciler(deps);
	const timer = setInterval(() => {
		check().catch((err) => {
			log.error('DC reconcile check failed', err);
		});
	}, CHECK_INTERVAL_MS);
	timer.unref();
	return timer;
}
