package dev.briefy.builds;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class GreetingTest {
  @Test
  public void greetsByName() { assertEquals("Hello World", Greeting.of("world")); }
}
