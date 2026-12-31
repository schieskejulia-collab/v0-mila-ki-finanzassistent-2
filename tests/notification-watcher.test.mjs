import test from 'node:test'
import assert from 'node:assert/strict'
import { watchUnreadNotifications } from '../lib/notification-watcher.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))

function fakeClient({failSubscribe=false, failQuery=false, failRemove=false}={}) {
  const channels = new Map()
  const removed = []
  let queries = 0
  let count = 3
  const client = {
    from(table) {
      assert.equal(table, 'notifications')
      return {select() { return this }, async is(key, value) {
        assert.equal(key, 'read_at')
        assert.equal(value, null)
        queries++
        if (failQuery) throw Error('unavailable')
        return {count,error:null}
      }}
    },
    channel(topic) {
      if (channels.has(topic)) return channels.get(topic)
      const channel = {
        topic,
        subscribed: false,
        on(type, filter, cb) {
          if (this.subscribed) throw Error('cannot add postgres_changes callbacks after subscribe()')
          assert.equal(type,'postgres_changes')
          assert.equal(filter.table,'notifications')
          this.onChange=cb
          return this
        },
        subscribe(callback) {
          if (failSubscribe) throw Error('unavailable')
          this.subscribed=true
          this.onStatus=callback
          callback('SUBSCRIBED')
          return this
        }
      }
      channels.set(topic, channel)
      return channel
    },
    async removeChannel(channel) {
      removed.push(channel.topic)
      // Simulate teardown that is not complete when the component mounts again.
      await tick()
      channels.delete(channel.topic)
      if (failRemove) throw Error('unavailable')
      return 'ok'
    }
  }
  return {client, channels, removed, queryCount:()=>queries, setCount:(n)=>{count=n}}
}

test('simultaneous mobile and desktop bells use independent subscriptions and refresh', async () => {
  const fake=fakeClient()
  const a=[],b=[]
  const stopA=watchUnreadNotifications(fake.client,n=>a.push(n))
  const stopB=watchUnreadNotifications(fake.client,n=>b.push(n))
  await tick()
  assert.equal(fake.channels.size,2)
  assert.deepEqual(a,[3])
  assert.deepEqual(b,[3])
  fake.setCount(5)
  for(const ch of fake.channels.values())ch.onChange()
  await tick()
  assert.deepEqual(a,[3,5])
  assert.deepEqual(b,[3,5])
  stopA()
  await tick()
  assert.equal(fake.channels.size,1)
  fake.setCount(8)
  for(const ch of fake.channels.values())ch.onChange()
  await tick()
  assert.deepEqual(a,[3,5])
  assert.deepEqual(b,[3,5,8])
  stopB()
  await tick()
  assert.equal(fake.channels.size,0)
})

test('rapid unmount/remount cannot reuse an already subscribed topic',async()=>{
  const fake=fakeClient()
  const stop=watchUnreadNotifications(fake.client,()=>{})
  const [old]=fake.channels.keys()
  stop()
  const received=[]
  const stopAgain=watchUnreadNotifications(fake.client,n=>received.push(n))
  assert.equal(fake.channels.size,2)
  await tick()
  assert.equal(fake.channels.has(old),false)
  assert.deepEqual(received,[3])
  stopAgain()
  await tick()
})

test('notifications degrade without throwing when query, subscribe or cleanup fails',async()=>{
  const fake=fakeClient({failSubscribe:true,failQuery:true,failRemove:true})
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  await tick()
  assert.equal(fake.queryCount(),1)
  assert.deepEqual(got,[])
  stop()
  await tick()
  assert.equal(fake.channels.size,0)
})

test('late refresh cannot update an unmounted bell',async()=>{
  const fake=fakeClient()
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  stop()
  await tick()
  assert.deepEqual(got,[])
})

// Drive result timing explicitly so an event can arrive while a database
// snapshot is still pending. No real accounts or subscriptions.
function deferredClient() {
  const pending=[]
  let statusCallback, changeCallback
  const channel={
    on(type,filter,cb) { changeCallback=cb; return this },
    subscribe(cb) { statusCallback=cb; return this },
  }
  return {
    pending, status:s=>statusCallback(s), change:()=>changeCallback(),
    client:{
      from() {return {select(){return this},is(){return new Promise((resolve,reject)=>pending.push({resolve,reject}))}}},
      channel(){return channel},
      async removeChannel(){return 'ok'},
    },
  }
}

test('overlapping notification events coalesce and refresh the latest count without publishing the stale snapshot',async()=>{
  const fake=deferredClient()
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  try {
    assert.equal(fake.pending.length,1)
    fake.status('SUBSCRIBED')
    fake.change()
    fake.change()
    assert.equal(fake.pending.length,1)
    fake.pending[0].resolve({count:2,error:null})
    await tick()
    assert.equal(fake.pending.length,2)
    assert.deepEqual(got,[])
    fake.pending[1].resolve({count:7,error:null})
    await tick()
    assert.deepEqual(got,[7])
    assert.equal(fake.pending.length,2)
  } finally { stop() }
})

test('SUBSCRIBED reconciles an earlier failed initial count even without a realtime error',async()=>{
  const fake=deferredClient()
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  try {
    fake.pending[0].resolve({count:null,error:{message:'unavailable'}})
    await tick()
    assert.deepEqual(got,[])
    fake.status('SUBSCRIBED')
    assert.equal(fake.pending.length,2)
    fake.pending[1].resolve({count:4,error:null})
    await tick()
    assert.deepEqual(got,[4])
  } finally {stop()}
})

test('SUBSCRIBED while initial count is pending retries after initial failure',async()=>{
  const fake=deferredClient()
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  try {
    fake.status('SUBSCRIBED')
    fake.pending[0].reject(Error('temporarily unavailable'))
    await tick()
    assert.equal(fake.pending.length,2)
    fake.pending[1].resolve({count:6,error:null})
    await tick()
    assert.deepEqual(got,[6])
  } finally {stop()}
})

test('unmount cancels queued refresh and ignores later subscription events',async()=>{
  const fake=deferredClient()
  const got=[]
  const stop=watchUnreadNotifications(fake.client,n=>got.push(n))
  fake.status('SUBSCRIBED')
  fake.change()
  stop()
  fake.pending[0].resolve({count:5,error:null})
  await tick()
  fake.change()
  fake.status('SUBSCRIBED')
  assert.equal(fake.pending.length,1)
  assert.deepEqual(got,[])
})
