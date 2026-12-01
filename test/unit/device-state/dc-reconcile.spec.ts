import { expect } from 'chai';

import {
	createReconciler,
	findMissingServices,
	MIN_TRIGGER_GAP_MS,
} from '~/src/device-state/dc-reconcile';
import type { TargetApps } from '~/src/types';

const APP = 'deadbeef';
const HOST = 'cafebabe';

const target = {
	[APP]: {
		id: 2,
		name: 'gorgon',
		class: 'fleet',
		releases: {
			rel1: {
				id: 1,
				services: { warden: {}, gatekeeper: {}, Grafana: {} },
				volumes: {},
				networks: {},
			},
		},
	},
	[HOST]: {
		id: 3,
		name: 'hostapp',
		class: 'app',
		is_host: true,
		releases: {
			rel2: { id: 2, services: { hostsvc: {} }, volumes: {}, networks: {} },
		},
	},
} as unknown as TargetApps;

describe('dc-reconcile', () => {
	describe('findMissingServices', () => {
		it('reports target services without any container', () => {
			const missing = findMissingServices(target, [
				{ appUuid: APP, serviceName: 'gatekeeper' },
				{ appUuid: APP, serviceName: 'Grafana' },
			]);
			expect(missing).to.deep.equal(['warden']);
		});

		it('ignores host apps and apps without a release', () => {
			const noRelease = {
				...target,
				other: { id: 4, name: 'x', class: 'fleet', releases: {} },
			} as unknown as TargetApps;
			const missing = findMissingServices(noRelease, [
				{ appUuid: APP, serviceName: 'warden' },
				{ appUuid: APP, serviceName: 'gatekeeper' },
				{ appUuid: APP, serviceName: 'Grafana' },
			]);
			expect(missing).to.deep.equal([]);
		});

		it('does not count containers of another app', () => {
			const missing = findMissingServices(target, [
				{ appUuid: 'other', serviceName: 'warden' },
				{ appUuid: APP, serviceName: 'gatekeeper' },
				{ appUuid: APP, serviceName: 'Grafana' },
			]);
			expect(missing).to.deep.equal(['warden']);
		});
	});

	describe('createReconciler', () => {
		function setup(
			containers: Array<{ appUuid: string; serviceName: string }>,
		) {
			let time = 0;
			let applying = false;
			let triggers = 0;
			const check = createReconciler({
				getTarget: () => Promise.resolve(target),
				getContainers: () => Promise.resolve(containers),
				isApplying: () => applying,
				triggerApply: () => {
					triggers++;
				},
				now: () => time,
			});
			return {
				check,
				advance: (ms: number) => (time += ms),
				setApplying: (v: boolean) => (applying = v),
				triggers: () => triggers,
			};
		}

		it('triggers an apply when a service is missing', async () => {
			const s = setup([{ appUuid: APP, serviceName: 'gatekeeper' }]);
			expect(await s.check()).to.deep.equal(['warden', 'Grafana']);
			expect(s.triggers()).to.equal(1);
		});

		it('does nothing when all services have containers', async () => {
			const s = setup([
				{ appUuid: APP, serviceName: 'warden' },
				{ appUuid: APP, serviceName: 'gatekeeper' },
				{ appUuid: APP, serviceName: 'Grafana' },
			]);
			expect(await s.check()).to.deep.equal([]);
			expect(s.triggers()).to.equal(0);
		});

		it('skips the check while an apply is running', async () => {
			const s = setup([]);
			s.setApplying(true);
			expect(await s.check()).to.deep.equal([]);
			expect(s.triggers()).to.equal(0);
		});

		it('rate-limits repeated triggers', async () => {
			const s = setup([]);
			s.advance(MIN_TRIGGER_GAP_MS);
			await s.check();
			s.advance(MIN_TRIGGER_GAP_MS - 1);
			await s.check();
			expect(s.triggers()).to.equal(1);
			s.advance(1);
			await s.check();
			expect(s.triggers()).to.equal(2);
		});
	});
});
