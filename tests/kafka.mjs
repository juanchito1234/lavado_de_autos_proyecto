import { test } from "node:test";
import assert from "node:assert/strict";
import { KafkaContainer } from "@testcontainers/kafka";
import { Kafka, logLevel } from "kafkajs";
test("Publicación y consumo de Kafka", async () => {
  const container = process.env.TEST_KAFKA_BROKERS
    ? { getHost: () => "", getMappedPort: () => 0, stop: async () => {} }
    : await new KafkaContainer("confluentinc/cp-kafka:7.5.0")
        .withKraft()
        .start();
  const kafka = new Kafka({
    clientId: "test",
    brokers: process.env.TEST_KAFKA_BROKERS?.split(",") || [
      container.getHost() + ":" + container.getMappedPort(9093),
    ],
    logLevel: logLevel.NOTHING,
  });
  const producer = kafka.producer(),
    consumer = kafka.consumer({ groupId: "test-notifications" });
  try {
    await producer.connect();
    await consumer.connect();
    const admin = kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        topics: [
          { topic: "booking-events", numPartitions: 1, replicationFactor: 1 },
        ],
      });
    } finally {
      await admin.disconnect();
    }
    await consumer.subscribe({ topic: "booking-events", fromBeginning: true });
    const received = new Promise((ok, fail) => {
      const timer = setTimeout(
        () => fail(Error("No se recibió el evento")),
        30000,
      );
      consumer
        .run({
          eachMessage: async ({ message }) => {
            clearTimeout(timer);
            ok(JSON.parse(message.value));
          },
        })
        .catch(fail);
    });
    await producer.send({
      topic: "booking-events",
      messages: [
        {
          key: "tenant-test",
          value: JSON.stringify({ event: "BookingCreated" }),
        },
      ],
    });
    assert.equal((await received).event, "BookingCreated");
  } finally {
    await consumer.disconnect();
    await producer.disconnect();
    await container.stop();
  }
});
