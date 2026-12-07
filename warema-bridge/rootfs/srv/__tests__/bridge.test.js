// Mocked dependencies
jest.mock('mqtt', () => ({
  connect: jest.fn()
}));
jest.mock('warema-wms-venetian-blinds', () => ({
  WaremaWmsVenetianBlinds: jest.fn()
}));

describe('bridge.js', () => {
  let clientMock, stickUsbMock, bridge, registerDevice, registerDevices, callback, handlers;

  const setupBridge = ({ ignoredDevices = '', forceDevices = '', wmsChannel = '17', wmsPanId = 'FFFF', wmsKey = '' } = {}) => {
    jest.resetModules();
    process.removeAllListeners('SIGINT');
    process.env.IGNORED_DEVICES = ignoredDevices;
    process.env.FORCE_DEVICES = forceDevices;
    process.env.MQTT_SERVER = 'mqtt://localhost';
    process.env.MQTT_USER = 'user';
    process.env.MQTT_PASSWORD = 'password';
    process.env.WMS_CHANNEL = wmsChannel;
    process.env.WMS_PAN_ID = wmsPanId;
    process.env.WMS_KEY = wmsKey;

    handlers = {};
    clientMock = {
      publish: jest.fn(),
      subscribe: jest.fn(),
      on: jest.fn((event, handler) => {
        handlers[event] = handler;
      }),
      connect: jest.fn()
    };
    stickUsbMock = {
      vnBlindAdd: jest.fn(),
      vnBlindRemove: jest.fn(),
      scanDevices: jest.fn(),
      setPosUpdInterval: jest.fn(),
      vnBlindSetPosition: jest.fn(),
      vnBlindStop: jest.fn(),
      vnBlindsList: jest.fn()
    };

    require('mqtt').connect.mockReturnValue(clientMock);
    require('warema-wms-venetian-blinds').WaremaWmsVenetianBlinds.mockImplementation(() => stickUsbMock);

    bridge = require('../bridge.js');
    registerDevice = bridge.registerDevice;
    registerDevices = bridge.registerDevices;
    callback = bridge.callback;
    handlers.connect();
  };

  beforeEach(() => {
    setupBridge();
  });

  afterEach(() => {
    jest.clearAllMocks();
    process.removeAllListeners('SIGINT');
  });

  test('registerDevice should publish config for known device', () => {
    const element = { snr: 12345, type: 25 };
    registerDevice(element);
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/cover/12345/12345/config',
      expect.any(String),
      { retain: true }
    );
    expect(stickUsbMock.vnBlindAdd).toHaveBeenCalledWith(12345, '12345');
  });

  test('registerDevice should publish MQTT cover discovery with state and strict availability', () => {
    registerDevice({ snr: 12345, type: 25 });

    const discoveryCall = clientMock.publish.mock.calls.find(
      ([topic]) => topic === 'homeassistant/cover/12345/12345/config'
    );
    const payload = JSON.parse(discoveryCall[1]);

    expect(payload.availability_mode).toBe('all');
    expect(payload.device_class).toBe('blind');
    expect(payload.position_open).toBe(100);
    expect(payload.position_closed).toBe(0);
    expect(payload.state_topic).toBe('warema/12345/state');
    expect(payload.state_open).toBe('OPEN');
    expect(payload.state_opening).toBe('OPENING');
    expect(payload.state_closed).toBe('CLOSED');
    expect(payload.state_closing).toBe('CLOSING');
    expect(payload.state_stopped).toBe('STOPPED');
    expect(payload.tilt_status_topic).toBeUndefined();
    expect(payload.tilt_command_topic).toBeUndefined();
  });

  test('registerDevice should publish normalized tilt discovery only for tilt-capable covers', () => {
    registerDevice({ snr: 12345, type: 20 });

    const discoveryCall = clientMock.publish.mock.calls.find(
      ([topic]) => topic === 'homeassistant/cover/12345/12345/config'
    );
    const payload = JSON.parse(discoveryCall[1]);

    expect(payload.tilt_status_topic).toBe('warema/12345/tilt');
    expect(payload.tilt_command_topic).toBe('warema/12345/set_tilt');
    expect(payload.tilt_min).toBe(0);
    expect(payload.tilt_max).toBe(100);
    expect(payload).not.toHaveProperty('tilt_closed_value');
    expect(payload).not.toHaveProperty('tilt_opened_value');
  });

  test('registerDevice should ignore device in ignoredDevices', () => {
    setupBridge({ ignoredDevices: '12345' });
    const element = { snr: 12345, type: 25 };
    registerDevice(element);
    expect(stickUsbMock.vnBlindAdd).not.toHaveBeenCalled();
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/cover/12345/12345/config',
      expect.any(String),
      { retain: true }
    );
  });

  test('registerDevices should scan devices if forceDevices is empty', () => {
    process.env.FORCE_DEVICES = '';
    registerDevices();
    expect(stickUsbMock.scanDevices).toHaveBeenCalledWith({ autoAssignBlinds: false });
  });

  test('registerDevices should register forced devices', () => {
    setupBridge({ forceDevices: '111,222' });
    registerDevices();
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/cover/111/111/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/cover/222/222/config',
      expect.any(String),
      { retain: true }
    );
  });

  test('callback should handle wms-vb-init-completion', () => {
    const msg = { topic: 'wms-vb-init-completion' };
    callback(null, msg);
    expect(stickUsbMock.setPosUpdInterval).toHaveBeenCalledWith(30000);
  });

  test('callback should handle wms-vb-blind-position-update', () => {
    const msg = { topic: 'wms-vb-blind-position-update', payload: { snr: 12345, position: 50, angle: 10 } };
    callback(null, msg);
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/position', '50');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/tilt', '55');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'STOPPED');
  });

  test('callback should normalize Warema position and tilt values for MQTT', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 0, angle: -100 }
    });

    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/position', '100');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/tilt', '0');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'OPEN');

    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 100, angle: 100 }
    });

    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/position', '0');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/tilt', '100');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'CLOSED');
  });

  test('callback should publish a confirmed stopped state for intermediate position updates', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 80, angle: 10 }
    });

    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 40, angle: 10 }
    });

    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'STOPPED');
  });

  test('callback should clear commanded direction on the next confirmed position update', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 20, angle: 10 }
    });

    handlers.message('warema/12345/set', Buffer.from('CLOSE'));
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 60, angle: 10 }
    });
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 100, angle: 10 }
    });

    const publishedStates = clientMock.publish.mock.calls
      .filter(([topic]) => topic === 'warema/12345/state')
      .map(([, state]) => state);
    expect(publishedStates.slice(-3)).toEqual(['CLOSING', 'STOPPED', 'CLOSED']);
  });

  test('set_position should finish as stopped when its intermediate target is reached', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 20, angle: 10 }
    });

    handlers.message('warema/12345/set_position', Buffer.from('40'));
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 60, angle: 10 }
    });

    const publishedStates = clientMock.publish.mock.calls
      .filter(([topic]) => topic === 'warema/12345/state')
      .map(([, state]) => state);
    expect(publishedStates.slice(-2)).toEqual(['CLOSING', 'STOPPED']);
  });

  test('callback should handle wms-vb-rcv-weather-broadcast for new station', () => {
    const msg = {
      topic: 'wms-vb-rcv-weather-broadcast',
      payload: { weather: { snr: 999, lumen: 123, temp: 24, wind: 4, rain: false } }
    };
    callback(null, msg);
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/sensor/999/illuminance/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/sensor/999/temperature/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/sensor/999/wind_speed/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/binary_sensor/999/rain/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith('warema/999/illuminance/state', '123');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/999/temperature/state', '24');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/999/wind_speed/state', '4');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/999/rain/state', 'OFF');
    expect(clientMock.publish).toHaveBeenCalledWith('warema/999/availability', 'online', { retain: true });
  });

  test('callback should register Weather Station Pro type 63 as weather device', () => {
    callback(null, {
      topic: 'wms-vb-scanned-devices',
      payload: { devices: [{ snr: 1485190, type: 63 }] }
    });

    expect(stickUsbMock.vnBlindAdd).not.toHaveBeenCalledWith(1485190, '1485190');
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/sensor/1485190/wind_speed/config',
      expect.any(String),
      { retain: true }
    );
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/binary_sensor/1485190/rain/config',
      expect.any(String),
      { retain: true }
    );

    const discoveryCall = clientMock.publish.mock.calls.find(
      ([topic]) => topic === 'homeassistant/sensor/1485190/wind_speed/config'
    );
    const payload = JSON.parse(discoveryCall[1]);
    expect(payload.device.model).toBe('Weather Station Pro');
  });


  test('callback should publish halved wind speed for Weather Station Pro broadcasts', () => {
    callback(null, {
      topic: 'wms-vb-scanned-devices',
      payload: { devices: [{ snr: 1485190, type: 63 }] }
    });

    callback(null, {
      topic: 'wms-vb-rcv-weather-broadcast',
      payload: { weather: { snr: 1485190, wind: 4 } }
    });

    expect(clientMock.publish).toHaveBeenCalledWith('warema/1485190/wind_speed/state', '2');
  });


  test('callback should normalize Weather Station Pro wind values with decimals and comma strings', () => {
    callback(null, {
      topic: 'wms-vb-scanned-devices',
      payload: { devices: [{ snr: 1485190, type: 63 }] }
    });

    callback(null, {
      topic: 'wms-vb-rcv-weather-broadcast',
      payload: { weather: { snr: 1485190, wind: '4,5' } }
    });

    expect(clientMock.publish).toHaveBeenCalledWith('warema/1485190/wind_speed/state', '2.25');
  });

  test('callback should handle wms-vb-scanned-devices', () => {
    const msg = { topic: 'wms-vb-scanned-devices', payload: { devices: [{ snr: 222, type: 25 }] } };
    callback(null, msg);
    expect(clientMock.publish).toHaveBeenCalledWith(
      'homeassistant/cover/222/222/config',
      expect.any(String),
      { retain: true }
    );
    expect(stickUsbMock.vnBlindsList).toHaveBeenCalled();
  });

  test('callback should handle unknown message', () => {
    const msg = { topic: 'unknown-topic', payload: {} };
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    callback(null, msg);
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('UNKNOWN MESSAGE'));
    consoleSpy.mockRestore();
  });

  test('connect handler should subscribe and initialize stick', () => {
    expect(clientMock.publish).toHaveBeenCalledWith('warema/bridge/state', 'online', { retain: true });
    expect(clientMock.subscribe).toHaveBeenCalledWith('warema/+/set');
    expect(clientMock.subscribe).toHaveBeenCalledWith('warema/+/set_position');
    expect(clientMock.subscribe).toHaveBeenCalledWith('warema/+/set_tilt');
    expect(clientMock.subscribe).toHaveBeenCalledWith('homeassistant/status');
    expect(require('warema-wms-venetian-blinds').WaremaWmsVenetianBlinds).toHaveBeenCalledWith(
      '/dev/ttyUSB0',
      17,
      'FFFF',
      expect.any(String),
      expect.any(Object),
      expect.any(Function)
    );
  });

  test('connect handler should not reinitialize stick on MQTT reconnect', () => {
    const WaremaWmsVenetianBlinds = require('warema-wms-venetian-blinds').WaremaWmsVenetianBlinds;

    expect(WaremaWmsVenetianBlinds).toHaveBeenCalledTimes(1);

    handlers.connect();

    expect(WaremaWmsVenetianBlinds).toHaveBeenCalledTimes(1);
    expect(clientMock.publish).toHaveBeenCalledWith('warema/bridge/state', 'online', { retain: true });
    expect(clientMock.subscribe).toHaveBeenCalledWith('warema/+/set');
  });

  test('message handler should control blinds', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 20, angle: 30 }
    });
    handlers.message('warema/12345/set', Buffer.from('CLOSE'));
    expect(stickUsbMock.vnBlindSetPosition).toHaveBeenCalledWith(12345, 100);
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'CLOSING');
    handlers.message('warema/12345/set', Buffer.from('OPEN'));
    expect(stickUsbMock.vnBlindSetPosition).toHaveBeenCalledWith(12345, 0);
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'OPENING');
    handlers.message('warema/12345/set', Buffer.from('STOP'));
    expect(stickUsbMock.vnBlindStop).toHaveBeenCalledWith(12345);
    expect(clientMock.publish).toHaveBeenCalledWith('warema/12345/state', 'STOPPED');
    handlers.message('warema/12345/set_position', Buffer.from('55'));
    expect(stickUsbMock.vnBlindSetPosition).toHaveBeenCalledWith(12345, 45, 30);
    handlers.message('warema/12345/set_tilt', Buffer.from('10'));
    expect(stickUsbMock.vnBlindSetPosition).toHaveBeenCalledWith(12345, 45, -80);
  });

  test('message handler should allow set_position without a cached tilt value', () => {
    handlers.message('warema/12345/set_position', Buffer.from('55'));

    expect(stickUsbMock.vnBlindSetPosition).toHaveBeenCalledWith(12345, 45);
  });

  test('message handler should rescan when homeassistant online', () => {
    registerDevice({ snr: 12345, type: 25 });
    handlers.message('homeassistant/status', Buffer.from('online'));
    expect(stickUsbMock.vnBlindRemove).toHaveBeenCalledWith(12345);
    expect(stickUsbMock.scanDevices).toHaveBeenCalledWith({ autoAssignBlinds: false });
  });

  test('message handler should ignore bridge state topic', () => {
    handlers.message('warema/bridge/state', Buffer.from('offline'));
    expect(stickUsbMock.vnBlindSetPosition).not.toHaveBeenCalled();
    expect(stickUsbMock.vnBlindStop).not.toHaveBeenCalled();
  });


  test('message handler should ignore out-of-range numeric payloads', () => {
    callback(null, {
      topic: 'wms-vb-blind-position-update',
      payload: { snr: 12345, position: 20, angle: 30 }
    });

    handlers.message('warema/12345/set_position', Buffer.from('200'));
    handlers.message('warema/12345/set_tilt', Buffer.from('-101'));

    expect(stickUsbMock.vnBlindSetPosition).not.toHaveBeenCalled();
  });

  test('message handler should ignore invalid serial topic', () => {
    handlers.message('warema/not-a-number/set', Buffer.from('OPEN'));
    expect(stickUsbMock.vnBlindSetPosition).not.toHaveBeenCalled();
    expect(stickUsbMock.vnBlindStop).not.toHaveBeenCalled();
  });

  test('connect handler should sanitize invalid WMS settings', () => {
    setupBridge({ wmsChannel: '99', wmsPanId: 'bad-pan', wmsKey: 'bad-key' });
    expect(require('warema-wms-venetian-blinds').WaremaWmsVenetianBlinds).toHaveBeenCalledWith(
      '/dev/ttyUSB0',
      17,
      'FFFF',
      '00112233445566778899AABBCCDDEEFF',
      expect.any(Object),
      expect.any(Function)
    );
  });
});
