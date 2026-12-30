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
