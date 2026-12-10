/* eslint-env mocha */
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createSerializer, createDeserializer } = require('../src/transforms/serializer')
const { keyPair, sessionKeys } = require('../src/transforms/sessionKeys')
const minecraft = require('../src/datatypes/minecraft')

describe('26.4v wire codecs', () => {
  for (const compiled of [true, false]) {
    function check (state, toClient, name, params, hex) {
      const options = { version: '26.4', state, compiled }
      const ser = createSerializer({ ...options, isServer: toClient })
      const des = createDeserializer({ ...options, isServer: !toClient })
      const buffer = Buffer.from(hex, 'hex')
      const decoded = des.parsePacketBuffer(buffer)
      assert.equal(decoded.metadata.size, buffer.length)
      assert.equal(decoded.data.name, name)
      assert.deepEqual(ser.createPacketBuffer({ name, params }), buffer)
      assert.deepEqual(ser.createPacketBuffer(decoded.data), buffer)
      return decoded.data.params
    }

    it(`reads flat and stepped entity motion with compiled=${compiled}`, () => {
      const linear = { onGround: true, steps: [{ ticks: 0, dX: -2, dY: 1, dZ: 3 }] }
      const stepped = { onGround: false, startImmediately: true, steps: [{ ticks: 2, dX: 7, dY: -2, dZ: 4 }, { ticks: 128, dX: 0, dY: 5, dZ: -1 }] }
      const flat = { entityId: 42, move: linear }
      const rotated = { entityId: 42, move: stepped, yaw: -5, pitch: 1 }
      assert.deepEqual(check('play', true, 'rel_entity_move', flat, '372a01fffe00010003'), flat)
      assert.deepEqual(check('play', true, 'entity_move_look', rotated, '382a0401020007fffe0004800100000005fffffb01'), rotated)
    })

    it(`reads connection-option messages with compiled=${compiled}`, () => {
      check('login', true, 'compress', { threshold: 256 }, '038002')
      check('login', true, 'apply_options', { options: 1 }, '0601')
      check('login', false, 'options_applied', {}, '05')
    })
  }

  it('distinguishes a 26.3 stepped move from the 26.4 form', () => {
    const data = Buffer.from('03040005fffa0007', 'hex')
    const result = minecraft.entityDelta[0](data, 0)
    assert.deepEqual(result.value, { onGround: true, steps: [{ ticks: 4, dX: 5, dY: -6, dZ: 7 }] })
    assert.equal(result.size, data.length)
    assert.throws(() => minecraft.entityDeltaV2[0](data, 0), /Incomplete/)
  })

  it('sends plain login acknowledgement and compresses configuration settings', () => {
    const client = new EventEmitter()
    client.version = '26.4'
    client.state = 'login'
    const writes = []
    client.write = (name) => writes.push([name, client.state, client.compressionThreshold])
    require('../src/client/play')(client, {})
    require('../src/client/compress')(client, { protocolVersion: 778 })
    client.emit('compress', { threshold: 256 })
    assert.equal(client.compressionThreshold, undefined)
    client.emit('success', { username: 'Player', uuid: '00000000-0000-0000-0000-000000000001', options: 2 })
    assert.deepEqual(writes, [['login_acknowledged', 'login', undefined], ['settings', 'configuration', 256]])
  })

  it('derives separate directional streams and matching login digests', () => {
    const server = keyPair()
    const client = keyPair()
    const params = [server.publicKey, client.publicKey, 'server', 'Player', -15n, 778, true]
    const a = sessionKeys(server, ...params, true)
    const b = sessionKeys(client, ...params, false)
    assert.deepEqual(a.signature, b.signature)
    assert.match(a.serverId, /^[0-9A-V]{40}$/)
    assert.equal(a.serverId, b.serverId)
    const plain = Buffer.from('connection options')
    const serverWire = a.cipher.update(plain)
    const clientWire = b.cipher.update(plain)
    assert.notDeepEqual(serverWire, clientWire)
    assert.deepEqual(b.decipher.update(serverWire), plain)
    assert.deepEqual(a.decipher.update(clientWire), plain)
  })
})
