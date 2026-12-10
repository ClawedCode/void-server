@ui
Feature: Walkthroughs
  As an owner
  I want to run a scripted walkthrough in a full-screen stream view
  So that I can capture it with a screen recorder

  Scenario: A step that never completes fails the session with a timeout
    Given a walkthrough scenario targeting "/" with a step waiting for event "never" for 500 ms
    And a session for that walkthrough
    When I open the walkthrough stream view
    Then the walkthrough session should end "failed" with "Timed out waiting"
