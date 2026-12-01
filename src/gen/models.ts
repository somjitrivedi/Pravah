import { act, and, loop, seq, tau, xor } from '../model/process-tree.ts';
import { TIME, type SimulationModel } from './simulate.ts';

const { MINUTE, HOUR, DAY } = TIME;

export const runningExample: SimulationModel = {
  name: 'running-example',
  tree: seq(
    act('register request'),
    loop(
      seq(and(xor(act('examine thoroughly'), [act('examine casually'), 2]), act('check ticket')), act('decide')),
      act('reinitiate request'),
      0.25,
    ),
    xor(act('pay compensation'), act('reject request')),
  ),
  activities: {
    'register request': { meanDuration: 10 * MINUTE, meanWait: 5 * MINUTE },
    'examine thoroughly': { meanDuration: 2 * HOUR, meanWait: 4 * HOUR },
    'check ticket': { meanDuration: 15 * MINUTE, meanWait: 2 * HOUR },
    decide: { meanDuration: 30 * MINUTE, meanWait: 6 * HOUR },
  },
};

export const orderToCash: SimulationModel = {
  name: 'order-to-cash',
  tree: seq(
    act('Create Sales Order'),
    xor(tau(), [act('Change Price'), 0.15]),
    xor(seq(act('Credit Check'), xor(tau(), [act('Credit Block Released'), 0.2])), [tau(), 3]),
    and(act('Pick Goods'), act('Generate Invoice')),
    act('Ship Goods'),
    xor([tau(), 9], act('Change Delivery Date')),
    act('Send Invoice'),
    loop(act('Receive Payment'), act('Send Dunning Letter'), 0.12),
    xor([tau(), 19], act('Process Return')),
    act('Clear Invoice'),
  ),
  activities: {
    'Create Sales Order': { meanDuration: 10 * MINUTE, meanWait: 1 * MINUTE, resources: ['Sales-1', 'Sales-2', 'Sales-3'] },
    'Change Price': { meanDuration: 5 * MINUTE, meanWait: 4 * HOUR, resources: ['Sales-1', 'Sales-2', 'Sales-3'] },
    'Credit Check': { meanDuration: 20 * MINUTE, meanWait: 8 * HOUR, resources: ['Finance-1', 'Finance-2'] },
    'Credit Block Released': { meanDuration: 10 * MINUTE, meanWait: 2 * DAY, resources: ['Finance-1'] },
    'Pick Goods': { meanDuration: 1 * HOUR, meanWait: 12 * HOUR, resources: ['Warehouse-1', 'Warehouse-2', 'Warehouse-3', 'Warehouse-4'] },
    'Generate Invoice': { meanDuration: 5 * MINUTE, meanWait: 6 * HOUR, resources: ['Billing-1', 'Billing-2'] },
    'Ship Goods': { meanDuration: 2 * HOUR, meanWait: 1 * DAY, resources: ['Logistics-1', 'Logistics-2'] },
    'Change Delivery Date': { meanDuration: 5 * MINUTE, meanWait: 1 * DAY, resources: ['Logistics-1'] },
    'Send Invoice': { meanDuration: 5 * MINUTE, meanWait: 4 * HOUR, resources: ['Billing-1', 'Billing-2'] },
    'Receive Payment': { meanDuration: 1 * MINUTE, meanWait: 20 * DAY, resources: ['Bank'] },
    'Send Dunning Letter': { meanDuration: 10 * MINUTE, meanWait: 3 * DAY, resources: ['Billing-1', 'Billing-2'] },
    'Process Return': { meanDuration: 2 * HOUR, meanWait: 5 * DAY, resources: ['Warehouse-1', 'Warehouse-2'] },
    'Clear Invoice': { meanDuration: 2 * MINUTE, meanWait: 1 * DAY, resources: ['Finance-1', 'Finance-2'] },
  },
  caseAttributes: [
    { key: 'region', values: ['North', 'South', 'East', 'West'], weights: [4, 3, 2, 1] },
    { key: 'channel', values: ['Web', 'EDI', 'Phone'], weights: [5, 3, 2] },
    { key: 'orderValue', values: [250, 1200, 5000, 25000], weights: [5, 3, 1.5, 0.5] },
  ],
};

export const purchaseToPay: SimulationModel = {
  name: 'purchase-to-pay',
  tree: seq(
    act('Create Purchase Requisition'),
    loop(act('Approve Requisition'), act('Rework Requisition'), 0.1),
    act('Create Purchase Order'),
    xor([tau(), 4], act('Change Quantity')),
    and(act('Record Goods Receipt'), act('Record Invoice Receipt')),
    xor([tau(), 6], seq(act('Block Invoice'), act('Remove Payment Block'))),
    act('Clear Invoice'),
  ),
  activities: {
    'Approve Requisition': { meanDuration: 10 * MINUTE, meanWait: 1 * DAY, resources: ['Manager-1', 'Manager-2'] },
    'Record Goods Receipt': { meanDuration: 30 * MINUTE, meanWait: 7 * DAY },
    'Record Invoice Receipt': { meanDuration: 15 * MINUTE, meanWait: 5 * DAY },
    'Block Invoice': { meanDuration: 5 * MINUTE, meanWait: 1 * HOUR },
    'Remove Payment Block': { meanDuration: 10 * MINUTE, meanWait: 4 * DAY },
    'Clear Invoice': { meanDuration: 5 * MINUTE, meanWait: 10 * DAY },
  },
  caseAttributes: [
    { key: 'vendor', values: ['Acme', 'Globex', 'Initech', 'Umbrella', 'Hooli'] },
    { key: 'category', values: ['IT', 'Facilities', 'Services'], weights: [3, 2, 1] },
  ],
};

export const helpdesk: SimulationModel = {
  name: 'helpdesk',
  tree: seq(
    act('Open Ticket'),
    xor(act('Assign L1'), [act('Assign L2'), 0.4]),
    loop(
      seq(act('Investigate'), xor([tau(), 3], act('Wait for Customer'))),
      act('Reopen'),
      0.2,
    ),
    xor([act('Resolve'), 9], act('Escalate to Vendor')),
    act('Close Ticket'),
  ),
  activities: {
    'Open Ticket': { meanDuration: 2 * MINUTE, meanWait: 0 },
    Investigate: { meanDuration: 45 * MINUTE, meanWait: 3 * HOUR, resources: ['Agent-1', 'Agent-2', 'Agent-3', 'Agent-4', 'Agent-5'] },
    'Wait for Customer': { meanDuration: 1 * MINUTE, meanWait: 2 * DAY, resources: ['Customer'] },
    'Escalate to Vendor': { meanDuration: 30 * MINUTE, meanWait: 4 * DAY, resources: ['Vendor'] },
  },
  caseAttributes: [{ key: 'priority', values: ['low', 'medium', 'high', 'critical'], weights: [4, 3, 2, 1] }],
};

export const MODELS: Record<string, SimulationModel> = {
  'running-example': runningExample,
  'order-to-cash': orderToCash,
  'purchase-to-pay': purchaseToPay,
  helpdesk,
};
