jest.mock('../../src/probes.js', () => [
  { name: 'Temp Fermenter', id: 'fermenter', value: null, compensate: value => value },
  { name: 'Temp Ambient', id: 'ambient', value: null, compensate: value => value },
  { name: 'Temp Glycol', id: 'glycol', value: null, compensate: value => value },
  { name: 'Temp Kettle', id: 'kettle', value: null, compensate: value => value }
]);

jest.mock('ds18x20', () => ({
  isDriverLoaded: jest.fn(callback => callback(null, true)),
  list: jest.fn(callback => callback(null, [])),
  get: jest.fn((id, callback) => callback(null, mockTemperatures[id])),
  getAll: jest.fn(callback => callback(null, { ...mockTemperatures }))
}), { virtual: true });

jest.mock('../../src/broker.js', () => ({
  create: jest.fn(() => jest.fn()),
  destroy: jest.fn(),
  subscribe: jest.fn(() => ({})),
  unSubscribe: jest.fn()
}));

jest.mock('../../src/brewstack/common/brewlog.js', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), critical: jest.fn(), debug: jest.fn()
}));

jest.mock('../../controllers/brewfather-stream.js', () => ({
  post: jest.fn().mockResolvedValue({})
}));

jest.mock('../../src/services/mysql-service.js', () => ({
  getBrewname: jest.fn(() => 'Test brew')
}));

jest.mock('../../src/services/pump-service.js', () => ({
  chillPumpName: 'Pump Glycol',
  on: jest.fn(),
  off: jest.fn()
}));

jest.mock('../../src/services/glycol-heater-service.js', () => ({
  switchOn: jest.fn(), switchOff: jest.fn()
}));

jest.mock('../../src/services/glycol-chiller-service.js', () => ({
  switchOn: jest.fn(), switchOff: jest.fn(), isOn: jest.fn(() => false)
}));

jest.mock('../../src/services/kettle-heater-service.js', () => ({
  MAX_W: 3000, setPower: jest.fn()
}));

const temp = require('../../src/services/temp-service.js');
const brewfather = require('../../src/services/brewfather-service.js');
const glycol = require('../../src/services/glycol-service.js');
const tempController = require('../../src/services/temp-controller-service.js');
const pumps = require('../../src/services/pump-service.js');
const glycolHeater = require('../../src/services/glycol-heater-service.js');
const glycolChiller = require('../../src/services/glycol-chiller-service.js');
const broker = require('../../src/broker.js');
const brewlog = require('../../src/brewstack/common/brewlog.js');
const { post } = require('../../controllers/brewfather-stream.js');

let mockTemperatures;

describe('temperature readings', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockTemperatures = { fermenter: 12, ambient: 5, glycol: 24, kettle: 14.4 };
    await temp.start(1);
  });

  afterEach(async () => {
    await glycol.stop();
    await temp.stop();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('Brewfather, control and polling use current unadjusted readings', async () => {
    for (let i = 0; i < 10; i++) {
      await brewfather.getFermenterTemp();
    }

    mockTemperatures.fermenter = 14.4;
    await brewfather.getFermenterTemp();
    expect(JSON.parse(post.mock.calls.at(-1)[0]).temp).toBe(14.4);
    expect(await temp.getFermenterTemp()).toBe(14.4);
    const readings = await temp.getStatus();
    expect(readings.find(reading => reading.name === 'Temp Fermenter').value).toBe(14.4);
  });

  test('stops glycol circulation when the fermenter sensor fails', async () => {
    await glycol.start(1);
    glycol.doSteps([JSON.stringify({ stepTemp: 13, stepTime: 1 })]);
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).toHaveBeenCalledWith('Pump Glycol');

    mockTemperatures.fermenter = 85;
    await jest.advanceTimersByTimeAsync(61000);
    expect(pumps.off).toHaveBeenCalledWith('Pump Glycol');
    expect(brewlog.error).toHaveBeenCalledWith(
      'glycol-service',
      expect.stringContaining('Fermenter temperature read failed')
    );

    pumps.on.mockClear();
    mockTemperatures.fermenter = 12;
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).toHaveBeenCalledWith('Pump Glycol');
  });

  test.each([
    ['heating', 5, 24, 12.7, 12.8, 12.9],
    ['cooling', 20, 4, 13.3, 13.2, 13.0]
  ])('%s circulation requires sustained demand and stops at the original threshold', async (
    mode, ambient, glycolTemp, startTemp, bandTemp, stopTemp
  ) => {
    mockTemperatures = { ...mockTemperatures, ambient, glycol: glycolTemp, fermenter: 13 };
    await glycol.start(1);
    glycol.doSteps([JSON.stringify({ stepTemp: 13, stepTime: 1 })]);
    await jest.advanceTimersByTimeAsync(60000);

    mockTemperatures.fermenter = startTemp;
    await jest.advanceTimersByTimeAsync(60000);
    mockTemperatures.fermenter = 13;
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).not.toHaveBeenCalled();

    mockTemperatures.fermenter = startTemp;
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).toHaveBeenCalledWith('Pump Glycol');

    pumps.off.mockClear();
    mockTemperatures.fermenter = bandTemp;
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.off).not.toHaveBeenCalled();
    mockTemperatures.fermenter = stopTemp;
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.off).toHaveBeenCalledWith('Pump Glycol');

    pumps.on.mockClear();
    mockTemperatures.fermenter = bandTemp;
    await jest.advanceTimersByTimeAsync(120000);
    expect(pumps.on).not.toHaveBeenCalled();
  });

  test('glycol heater stays in its current state inside the deadband', async () => {
    mockTemperatures.glycol = 22.7;
    await glycol.start(1);
    glycol.doSteps([JSON.stringify({ stepTemp: 13, stepTime: 1 })]);
    await jest.advanceTimersByTimeAsync(60000);
    expect(glycolHeater.switchOn).toHaveBeenCalled();

    const updateGlycolTemp = broker.subscribe.mock.calls.find(([name]) => name === 'Temp Glycol')[1];
    glycolHeater.switchOn.mockClear();
    glycolHeater.switchOff.mockClear();
    updateGlycolTemp(22.8);
    await jest.advanceTimersByTimeAsync(60000);
    expect(glycolHeater.switchOn).not.toHaveBeenCalled();
    expect(glycolHeater.switchOff).not.toHaveBeenCalled();

    updateGlycolTemp(23);
    await jest.advanceTimersByTimeAsync(60000);
    expect(glycolHeater.switchOff).toHaveBeenCalled();
    glycolHeater.switchOff.mockClear();
    updateGlycolTemp(22.8);
    await jest.advanceTimersByTimeAsync(60000);
    expect(glycolHeater.switchOn).not.toHaveBeenCalled();
    expect(glycolHeater.switchOff).not.toHaveBeenCalled();

    glycolChiller.isOn.mockReturnValueOnce(true);
    await jest.advanceTimersByTimeAsync(60000);
    expect(glycolHeater.switchOff).toHaveBeenCalled();
  });

  test('stops circulation if glycol can no longer heat the fermenter', async () => {
    await glycol.start(1);
    glycol.doSteps([JSON.stringify({ stepTemp: 13, stepTime: 1 })]);
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.on).toHaveBeenCalledWith('Pump Glycol');

    const updateGlycolTemp = broker.subscribe.mock.calls.find(([name]) => name === 'Temp Glycol')[1];
    updateGlycolTemp(11);
    pumps.off.mockClear();
    await jest.advanceTimersByTimeAsync(60000);
    expect(pumps.off).toHaveBeenCalledWith('Pump Glycol');
  });

  test('Brewfather reporting does not cause circulation above the target', async () => {
    temp.setSampleInterval(1000);
    for (let i = 0; i < 10; i++) {
      await brewfather.getFermenterTemp();
    }
    await glycol.start(1);
    glycol.doSteps([JSON.stringify({ stepTemp: 13, stepTime: 1 })]);

    await jest.advanceTimersByTimeAsync(59000);
    mockTemperatures.fermenter = 14.4;
    await brewfather.getFermenterTemp();
    await jest.advanceTimersByTimeAsync(1000);

    expect(pumps.on).not.toHaveBeenCalled();
    expect(pumps.off).toHaveBeenCalledWith('Pump Glycol');
  });

  test('the kettle controller uses the unadjusted reading', async () => {
    expect(await tempController.init(1000, 5, 100)).toBe(14.4);
  });

  test('simulation uses unadjusted readings', async () => {
    await temp.stop();
    await temp.start(2);
    const simulatedSensor = require('../../src/sim/ds18x20.js');
    simulatedSensor.set('Temp Fermenter', 14.4);

    expect(await temp.getFermenterTemp()).toBe(14.4);
    const readings = await temp.getStatus();
    expect(readings.find(reading => reading.name === 'Temp Fermenter').value).toBe(14.4);
  });
});
